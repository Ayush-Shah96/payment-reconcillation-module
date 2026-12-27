"""Cheque register (Master Data -> Cheque Entries).

A cheque credit in a bank statement often shows only a cheque or deposit-slip number, so the statement alone cannot say
whose money it is. The register supplies that: cheque number, customer, amount and, optionally, the invoices paid.
Two file layouts are read: a plain sheet with column headings, and the accounting system's Bank Book export (only the
entries whose Cheque No. is a 6-digit cheque number are taken from it).

Two kinds of cheque are kept apart (column "Type", or a sheet / file called PDC, or a cheque date still in the future):
  DEPOSIT  a cheque the customer or our accounts team banks now: the credit is expected within days.
  PDC      a post-dated cheque kept in hand and banked on its cheque date: UPCOMING until that date, DUE after it, then it
           is paired with the statement credit like any other cheque.

A cheque fills in the customer (and the invoice references the suggestion uses). It never saves an invoice mapping,
approves anything, or changes a receipt somebody has already worked on.
"""
from __future__ import annotations

import re
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import text
from sqlalchemy.orm import Session

from core.common import _upload_accounts, get_db
from apps.reconciliation import banks as bankparse
from apps.reconciliation.cache import bump_version
from apps.reconciliation.parser import INVOICE_REF
from apps.reconciliation.matching import _ELECTRONIC
from apps.reconciliation.routes import (_customer_context, _id, _identify, _num, _one, _read_all_sheets, _require_accounts,
                                        _require_user, _rows)
from apps.reconciliation.store import ALLOCATION, RECEIPT, audit, load_aliases
from apps.reconciliation import parties as party_rules

router = APIRouter()
CHEQUE = "recon.cheque"
_CHEQUE_NARRATION = re.compile(r"CHQ|CHEQUE|\bCLG\b|CLEARING|GBO FT FROM", re.I)

_HEADINGS = {
    "cheque": ("chequeno", "chqno", "chequenumber", "chqnumber", "instrumentno", "chequedd", "chequeddno"),
    "customer": ("customer", "customername", "party", "partyname", "nameoftheaccount", "particulars", "receivedfrom"),
    "amount": ("amount", "chequeamount", "chqamount", "amt", "debitamount", "receiptamount"),
    "date": ("chequedate", "depositdate", "date", "receiptdate", "chqdate", "voucherdate"),
    "bank": ("bank", "bankname", "depositbank", "depositedin"),
    "type": ("type", "chequetype", "chqtype", "deposittype", "paymenttype", "mode", "category", "kind", "instrumenttype"),
    "invoices": ("invoiceno", "invoices", "invoicenumber", "invoicenos", "billno", "againstbill", "agbillno"),
}


def cheque_key(number) -> str:
    """Digits without leading zeros, so 008539 in the books equals 8539 on the statement."""
    return re.sub(r"\D", "", str(number or "")).lstrip("0")


def bank_code(value) -> str | None:
    upper = str(value or "").upper()
    return next((code for code in ("KOTAK", "ICICI", "HSBC", "RBL", "YES") if code in upper), None)


def _norm(value) -> str:
    return re.sub(r"[^a-z]", "", str(value if value is not None else "").lower())


def _cell(row, i):
    return row[i] if i is not None and i < len(row) else None


def _text(value) -> str:
    return bankparse._clean(value) if value is not None else ""


def cheque_type(value) -> str | None:
    """DEPOSIT / PDC from a cell, a sheet name or a file name; None when it says neither."""
    upper = str(value or "").upper()
    if re.search(r"PDC|POST[\s-]*DATED|FUTURE|ADVANCE\s*CHEQUE", upper):
        return "PDC"
    if re.search(r"DEPOSIT|DIRECT|CURRENT|NORMAL|IMMEDIATE|BANKED|CLEARING|\bDEP\b", upper):
        return "DEPOSIT"
    return None


def _entry(number, customer, amount, on, bank, invoices, kind=None, explicit=False):
    """kind None means 'work it out': a cheque dated after today is a PDC, any other is a deposit."""
    kind = kind or ("PDC" if on and on > date.today() else "DEPOSIT")
    return {"chequeNo": number, "customer": customer, "amount": amount, "date": on, "bank": bank,
            "invoices": sorted(set(invoices)), "type": kind, "typeExplicit": bool(explicit)}


def _read_bank_book(grid) -> list[dict] | None:
    """The accounting system's Bank Book: one receipt line per voucher, followed by its 'Ag.Bill No.' lines."""
    header = next((i for i, r in enumerate(grid[:20]) if {"chequeno", "particulars"} <= {_norm(c) for c in r}), None)
    if header is None or "bankbook" not in "".join(_norm(c) for r in grid[:header] for c in r):
        return None
    account_titles = [_text(c) for r in grid[:header] for c in r
                      if _text(c) and bank_code(_text(c)) and "BOOK" not in _text(c).upper()]
    title = account_titles[0] if account_titles else ""
    bank = bank_code(title)
    keys = [_norm(c) for c in grid[header]]
    at = {name: keys.index(name) for name in ("particulars", "chequeno", "debitamount") if name in keys}
    if len(at) < 3:
        return None
    type_at = next((i for i, r in enumerate(grid[header - 1]) if _norm(r) == "doc"), 1)
    date_at = next((i for i, c in enumerate(keys) if c == "date"), 3)
    entries, merged, current = [], {}, None
    for row in grid[header + 1:]:
        name, doc_type = _text(_cell(row, at["particulars"])), _text(_cell(row, type_at))
        if doc_type:
            current = None
            # A Bank Book includes receipt, payment, contra and journal rows.
            # Only bank receipt vouchers may seed the cheque register.
            if doc_type.upper() != "BRE":
                continue
            number = _text(_cell(row, at["chequeno"]))
            amount = bankparse.to_amount(_cell(row, at["debitamount"]))
            if re.fullmatch(r"\d{6}", number) and amount and amount > 0 and not re.search(r"CONTRA|WCDL", name, re.I):
                key = (cheque_key(number), name)
                if key not in merged:
                    merged[key] = _entry(number, name, Decimal("0"), bankparse.to_date(_cell(row, date_at)), bank, [])
                    entries.append(merged[key])
                merged[key]["amount"] += amount
                current = merged[key]
        elif current and name.startswith("Ag.Bill No."):
            current["invoices"] = sorted(set(current["invoices"]) | set(INVOICE_REF.findall(name.upper())))
    return entries


def _read_sheet(grid, hint=None) -> list[dict] | None:
    for h, row in enumerate(grid[:20]):
        keys = [_norm(c) for c in row]
        at = {field: next((keys.index(a) for a in names if a in keys), None) for field, names in _HEADINGS.items()}
        if None in (at["cheque"], at["customer"], at["amount"]):
            continue
        entries = []
        for r in grid[h + 1:]:
            number, customer = _text(_cell(r, at["cheque"])), _text(_cell(r, at["customer"]))
            amount = bankparse.to_amount(_cell(r, at["amount"]))
            if cheque_key(number) and customer and amount and amount > 0:
                said = cheque_type(_cell(r, at["type"])) if at["type"] is not None else None
                entries.append(_entry(number, customer, amount, bankparse.to_date(_cell(r, at["date"])),
                                      bank_code(_cell(r, at["bank"])), INVOICE_REF.findall(_text(_cell(r, at["invoices"])).upper()),
                                      said or hint, explicit=bool(said or hint)))
        return entries
    return None


def parse_cheques(grid, hint=None) -> list[dict] | None:
    """Entries of one worksheet, or None when it is in neither layout. hint: 'PDC' / 'DEPOSIT' taken from the sheet or file name."""
    book = _read_bank_book(grid)
    return book if book is not None else _read_sheet(grid, hint)


def apply_cheques(db) -> int:
    """Pair waiting register entries with statement credits. One cheque pays one credit.

    A credit is accepted when it has the same amount (within Rs 1), the same bank when the register names one, a date from
    3 days before to 10 days after the cheque date, and either prints the cheque number or is the only cheque-like
    credit that fits."""
    waiting = _rows(db, f'''SELECT c.* FROM {CHEQUE} c WHERE c."customerKey" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM {RECEIPT} r WHERE r.id=c."receiptId" AND r.excluded=false) ORDER BY c."chequeDate", c."chequeNo"''')
    if not waiting:
        return 0
    taken = {r["rid"] for r in _rows(db, f'SELECT "receiptId" AS rid FROM {CHEQUE} WHERE "receiptId" IS NOT NULL')}
    _customers, _index, salesman_by_customer = _customer_context(db)
    done = 0
    for c in waiting:
        pdc = c.get("chequeType") == "PDC"       # banked on or just after its date, and may be banked a few days late
        low = c["chequeDate"] - timedelta(days=1 if pdc else 3) if c["chequeDate"] else date(2000, 1, 1)
        high = c["chequeDate"] + timedelta(days=15 if pdc else 10) if c["chequeDate"] else date(2100, 1, 1)
        found = _rows(db, f'''SELECT r.id, r.bank, r.particulars, r.utr, r."bankRef" AS ref, r."customerKey" AS ck, r."receiptDate" AS d,
                (r.status='PENDING' AND r.overridden=false AND COALESCE(r."salespersonStatus",'PENDING')<>'ACCEPTED'
                 AND r."allocatedInvoiceId" IS NULL AND NOT EXISTS (SELECT 1 FROM {ALLOCATION} a WHERE a."receiptId"=r.id)) AS untouched
            FROM {RECEIPT} r WHERE r.excluded=false AND abs(r.amount - :amt) <= 1 AND r."receiptDate" BETWEEN :lo AND :hi''',
                      {"amt": c["amount"], "lo": low, "hi": high})
        found = [r for r in found if r["id"] not in taken and (not c["bank"] or bank_code(r["bank"]) == c["bank"])]
        number = c["chequeKey"]
        prints = re.compile(rf"(?<!\d)0*{number}(?!\d)") if len(number) >= 4 else None
        hits = [r for r in found if prints and prints.search(f'{r["utr"] or ""} | {r["particulars"]} | {r["ref"] or ""}')
                and (r["untouched"] or r["ck"] == c["customerKey"])]
        if not hits:
            # Some banks (notably ICICI) expose an internal transaction id, not
            # the physical cheque number, and their narration can omit CHQ.
            # The cheque register itself is evidence. Accept the match only when
            # the customer/date/bank/amount window leaves exactly one credit.
            # An NEFT / RTGS / IMPS / UPI credit is not a cheque, whatever its amount.
            found = [r for r in found if not _ELECTRONIC.search(r["particulars"] or "")]
            same_customer = [r for r in found if r["ck"] == c["customerKey"]]
            if len(same_customer) == 1:
                hits = same_customer
            else:
                # For a still-unmapped statement credit, a unique candidate in
                # the strict cheque date/bank/amount window is also safe: the
                # register supplies the customer. Do not choose among multiples.
                unresolved = [r for r in found if not r["ck"]]
                if len(found) == 1 and len(unresolved) == 1:
                    hits = unresolved
                else:
                    cheque_like = [r for r in found if _CHEQUE_NARRATION.search(r["particulars"])
                                   and r["ck"] in (None, c["customerKey"])]
                    if len(cheque_like) != 1:
                        continue
                    hits = cheque_like
        hit = min(hits, key=lambda r: abs((r["d"] - c["chequeDate"]).days) if c["chequeDate"] else 0)
        db.execute(text(f'UPDATE {CHEQUE} SET "receiptId"=:r WHERE id=:id'), {"r": hit["id"], "id": c["id"]})
        taken.add(hit["id"])
        done += 1
        # Do not overwrite a salesperson's decision, but retain the invoice
        # references supplied by the cheque register as identification evidence.
        if hit["untouched"]:
            db.execute(text(f'''UPDATE {RECEIPT} SET "customerKey"=:ck, "customerName"=:cn, salesman=:sm, "customerSource"='CHEQUE',
                    "invoiceRefs"=COALESCE(NULLIF("invoiceRefs",''), NULLIF(:refs,'')) WHERE id=:id'''),
                       {"ck": c["customerKey"], "cn": c["customerName"], "sm": salesman_by_customer.get(str(c["customerKey"])),
                        "refs": c["invoices"] or "", "id": hit["id"]})
        elif c["invoices"]:
            db.execute(text(f'''UPDATE {RECEIPT} SET "invoiceRefs"=COALESCE(NULLIF("invoiceRefs",''), :refs)
                    WHERE id=:id AND "customerKey"=:ck'''), {"refs": c["invoices"], "id": hit["id"], "ck": c["customerKey"]})
    return done


def _register(db) -> dict:
    rows = _rows(db, f'''SELECT c."chequeNo" AS no, c."customerName" AS cname, c."customerKey" AS ck, c.amount, c."chequeDate" AS d,
            c.bank, c.invoices, c."chequeType" AS kind, r."receiptDate" AS rd, r.bank AS rbank
        FROM {CHEQUE} c LEFT JOIN {RECEIPT} r ON r.id=c."receiptId" AND r.excluded=false
        ORDER BY (r.id IS NOT NULL), c."chequeDate" DESC NULLS LAST, c.amount DESC''')
    today = date.today()

    def status(r):
        if r["rd"]:
            return "MATCHED"
        if not r["ck"]:
            return "CUSTOMER_NOT_FOUND"
        if r["kind"] == "PDC":
            return "UPCOMING" if r["d"] and r["d"] > today else "DUE"      # UPCOMING: still to be banked; DUE: its date has come
        return "WAITING"

    entries = [{"chequeNo": r["no"], "customerName": r["cname"], "amount": _num(r["amount"]), "type": r["kind"] or "DEPOSIT",
                "date": r["d"].isoformat() if r["d"] else None, "bank": r["bank"], "invoices": r["invoices"],
                "status": status(r), "daysToDue": (r["d"] - today).days if r["kind"] == "PDC" and r["d"] and not r["rd"] else None,
                "creditDate": r["rd"].isoformat() if r["rd"] else None, "creditBank": r["rbank"]} for r in rows]
    # open items first; PDCs by the date they fall due (nearest first), deposits newest first
    entries.sort(key=lambda e: (e["status"] == "MATCHED", e["type"] != "PDC",
                                (date.fromisoformat(e["date"]).toordinal() if e["date"] else 10**7) * (1 if e["type"] == "PDC" else -1)))
    counts = {k: sum(1 for e in entries if e["status"] == k) for k in ("MATCHED", "WAITING", "CUSTOMER_NOT_FOUND", "UPCOMING", "DUE")}
    money = lambda k: round(sum(e["amount"] for e in entries if e["status"] == k), 2)
    return {"total": len(entries), "matched": counts["MATCHED"], "waiting": counts["WAITING"],
            "customerNotFound": counts["CUSTOMER_NOT_FOUND"], "pdcUpcoming": counts["UPCOMING"], "pdcDue": counts["DUE"],
            "pdcUpcomingAmount": money("UPCOMING"), "pdcDueAmount": money("DUE"), "waitingAmount": money("WAITING"),
            "entries": entries[:1000]}


def _save_entries(db, user, entries) -> tuple[int, int]:
    """Put entries in the register (the same cheque again is updated, never duplicated) and pair them with statement credits.
    Returns (new entries, entries paired now)."""
    customers, index, _salesmen = _customer_context(db)
    aliases, parties = load_aliases(db), party_rules.load_parties(db)
    exact = {c["name"].casefold(): c for c in customers}
    known: dict[str, dict | None] = {}
    added = 0
    for e in entries:
        label = e["customer"]
        if label not in known:
            known[label] = exact.get(label.casefold()) or _identify(label, label, customers, index, aliases, parties)
        hit = known[label]
        values = {"no": e["chequeNo"], "key": cheque_key(e["chequeNo"]), "ck": str(hit["id"]) if hit else None,
                  "cn": hit["name"] if hit else label, "amt": e["amount"], "d": e["date"], "bank": e["bank"],
                  "inv": ",".join(e["invoices"]), "src": e["file"], "by": user.get("name"),
                  "kind": e.get("type") or "DEPOSIT", "explicit": bool(e.get("typeExplicit"))}
        old = _one(db, f'SELECT id FROM {CHEQUE} WHERE "chequeKey"=:key AND amount=:amt AND "customerName"=:cn', values)
        if old:
            db.execute(text(f'''UPDATE {CHEQUE} SET "customerKey"=:ck, "chequeDate"=COALESCE(:d,"chequeDate"), bank=COALESCE(:bank,bank),
                    invoices=COALESCE(NULLIF(:inv,''),invoices),
                    "chequeType"=CASE WHEN :explicit OR "chequeDate" IS NULL THEN :kind ELSE "chequeType" END WHERE id=:id'''), {**values, "id": old["id"]})
        else:
            db.execute(text(f'''INSERT INTO {CHEQUE} (id,"chequeNo","chequeKey","customerKey","customerName",amount,"chequeDate",bank,invoices,
                    "sourceFile","uploadedByName","chequeType") VALUES (:id,:no,:key,:ck,:cn,:amt,:d,:bank,:inv,:src,:by,:kind)'''), {**values, "id": _id()})
            added += 1
    return added, apply_cheques(db)


@router.get("/reconciliation/upload/cheques")
def get_cheques(db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    return _register(db)


@router.post("/reconciliation/upload/cheques")
def upload_cheques(files: list[UploadFile] = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Add cheques to the register and pair them with credits already uploaded. Uploading a file again updates, never duplicates."""
    _upload_accounts(user)
    from apps.uploads.routes import _read_spreadsheet_raw
    entries, reports, total = [], [], 0
    for f in files:
        content = f.file.read()
        total += len(content)
        if total > 20 * 1024 * 1024:
            raise HTTPException(400, "The upload is too large.")
        name, found, read = f.filename or "cheques", [], False
        try:
            for _sheet, grid in _read_all_sheets(name, content, _read_spreadsheet_raw):
                parsed = parse_cheques(grid, cheque_type(_sheet) or cheque_type(name))
                if parsed is not None:
                    read, found = True, found + parsed
        except Exception:
            reports.append({"file": name, "entries": 0, "message": "The file could not be read."})
            continue
        entries += [{**e, "file": name} for e in found]
        reports.append({"file": name, "entries": len(found), "message": None if read else
                        "No cheque columns found. Needed headings: Cheque No, Customer, Amount (optional: Type, Date, Bank, Invoice No)."})
    if not entries:
        raise HTTPException(400, " ".join(f"{r['file']}: {r['message'] or 'no cheque entries found.'}" for r in reports))

    undated = sum(1 for e in entries if e["type"] == "PDC" and not e["date"])
    added, matched = _save_entries(db, user, entries)
    pdcs = sum(1 for e in entries if e["type"] == "PDC")
    audit(db, user, "CHEQUE_UPLOAD", f"{len(entries)} cheque entries read ({pdcs} PDC, {len(entries) - pdcs} direct deposit), {added} new, {matched} paired with statement credits")
    bump_version(db)
    db.commit()
    return {"files": reports, "read": len(entries), "added": added, "newlyMatched": matched, "readPdc": pdcs,
            "readDeposit": len(entries) - pdcs, "pdcWithoutDate": undated, **_register(db)}


@router.delete("/reconciliation/upload/cheques")
def clear_waiting_cheques(type: str | None = Query(None), db: Session = Depends(get_db), user=Depends(_require_user)):
    """Remove register entries that are not paired with a credit (to undo a wrong file). Paired ones stay.
    type=deposit or type=pdc removes only that kind; without it, both."""
    _upload_accounts(user)
    kind = {"deposit": "DEPOSIT", "pdc": "PDC"}.get(str(type or "").lower())
    if type and not kind:
        raise HTTPException(400, "type must be deposit or pdc.")
    removed = db.execute(text(f'''DELETE FROM {CHEQUE} c WHERE (CAST(:k AS text) IS NULL OR c."chequeType"=:k) AND NOT EXISTS
            (SELECT 1 FROM {RECEIPT} r WHERE r.id=c."receiptId" AND r.excluded=false)'''), {"k": kind}).rowcount
    audit(db, user, "CHEQUE_CLEAR", f"{removed} unpaired {kind or 'cheque'} entries removed")
    db.commit()
    return {"removed": int(removed or 0), **_register(db)}


@router.post("/reconciliation/upload/cheques/manual")
def add_cheque_manually(body: dict, db: Session = Depends(get_db), user=Depends(_require_user)):
    """One cheque typed in by hand. It is handled exactly like a row of an uploaded sheet."""
    _upload_accounts(user)
    number = _text(body.get("chequeNo"))
    customer = _text(body.get("customer"))
    try:
        amount = bankparse.to_amount(body.get("amount"))
    except Exception:
        amount = None
    if not cheque_key(number):
        raise HTTPException(400, "Enter the cheque number (digits).")
    if not customer:
        raise HTTPException(400, "Enter the customer name.")
    if not amount or amount <= 0:
        raise HTTPException(400, "Enter an amount greater than zero.")
    on = None
    if body.get("date"):
        on = bankparse.to_date(body.get("date"))
        if not on:
            raise HTTPException(400, "The date is not valid. Use the date picker.")
    invoices = INVOICE_REF.findall(_text(body.get("invoices")).upper())
    kind = cheque_type(body.get("type")) or None
    if kind == "PDC" and not on:
        raise HTTPException(400, "A post-dated cheque needs its cheque date.")
    entry = {**_entry(number, customer, amount, on, bank_code(body.get("bank")), invoices, kind, explicit=bool(kind)), "file": "Manual entry"}
    added, matched = _save_entries(db, user, [entry])
    audit(db, user, "CHEQUE_MANUAL", f"Cheque {number} for {customer}, {amount}: {'new' if added else 'already in the register'}, {matched} paired with a statement credit")
    bump_version(db)
    db.commit()
    reg = _register(db)
    found = next((e for e in reg["entries"] if cheque_key(e["chequeNo"]) == cheque_key(number) and e["amount"] == float(amount)), None)
    return {"added": added, "newlyMatched": matched, "status": found["status"] if found else None, "customerName": found["customerName"] if found else customer, **reg}
