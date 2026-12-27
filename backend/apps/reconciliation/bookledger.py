"""Ledger upload (Master Data -> Bank Statements -> Ledgers): the accounts team's own receipt book.

    The importer accepts both the older "Item Wise Bank Statement Data" report and the Tally Bank Book export
    used by the Accounts team in the supplied files. The Tally export has one BRE line per bill allocation,
    followed by an "Ag.Bill No." continuation row:

    Branch | Document Number | Date | Name of the Party (+ "Ag.Bill No.INV-GUJ-K04849 (Loc:005)") | Cheque No. | Receipt Amount | Payment Amount | Cleared

It is what accounts have BOOKED. Uploading it does three things, and uploading it again (or an overlapping one) never duplicates:

1. every receipt voucher is stored once (bank + voucher no. + date + amount);
2. each voucher is paired with its bank credit: the cheque / UTR number on the voucher is found in the credit's UTR or narration and the
   amount agrees to the rupee; without a reference, one credit of the same amount, bank and party inside the date window;
3. a credit that Sales has mapped to invoices and whose voucher names the same invoices is marked UPDATED (the step Accounts used to do by
   hand in Approved Invoices) and leaves the "To update" list. Anything that does not agree is left for a person, with the reason:
   the voucher names other invoices, or was booked on account.

A voucher whose credit nobody has mapped yet fills in the customer and the invoice numbers the suggestion uses (like the cheque register);
it never saves a mapping. Payments (the ledger's payment column) are not used.
"""
from __future__ import annotations

import hashlib
import re
from datetime import date, timedelta

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from sqlalchemy import text
from sqlalchemy.orm import Session

from core.common import _upload_accounts, get_db
from apps.reconciliation import banks as bankparse
from apps.reconciliation.cache import bump_version
from apps.reconciliation.cheques import bank_code
from apps.reconciliation.parser import INVOICE_REF, name_key
from apps.reconciliation import utrflow
from apps.reconciliation.routes import (_customer_context, _id, _identify, _num, _one, _read_all_sheets, _require_accounts, _require_user,
                                        _rows)
from apps.reconciliation.store import ALLOCATION, LEDGER, LINE, RECEIPT, audit, load_aliases
from apps.reconciliation import parties as party_rules

router = APIRouter()
STATES = ("UPDATED", "CHECK", "BOOKED", "UNMATCHED", "INTERNAL")
AMOUNT_TOLERANCE = 1.0                       # rupees
WINDOW_BEFORE, WINDOW_AFTER = 20, 7          # a credit is dated up to 20 days before its voucher, or up to 7 days after it
_BILL = re.compile(r"Ag\.?\s*Bill\s*No\.?\s*([A-Za-z0-9][A-Za-z0-9\-/]*)", re.I)
_CR = re.compile(r"_x000D_|\r")


def _norm(value) -> str:
    return re.sub(r"[^a-z]", "", str(value if value is not None else "").lower())


def ref_key(value) -> str:
    """A cheque / UTR number as one comparable string: letters and digits, upper case; a purely numeric one loses its leading zeros."""
    s = re.sub(r"[^A-Z0-9]", "", str(value or "").upper())
    return s.lstrip("0") if s.isdigit() else s


def _kind(party: str, bills: list[str]) -> str:
    if bills:
        return "BILL"
    up = party.upper()
    # Do not classify a customer whose legal name contains "Advance" (for
    # example ADVANCE PAINTS PVT LTD) as an advance receipt.  ON ACCOUNT must
    # be an explicit ledger description, not a substring of the party name.
    if re.search(r"\bON\s*A\s*/?\s*C\b|\bON\s+ACCOUNT\b", up):
        return "ON_ACCOUNT"
    if re.search(r"CONTRA|TRF FUND|TRANSFER|\bWCDL\b|\bLOAN\b", up):
        return "TRANSFER"
    return "OTHER"


def _parse_bank_book(grid: list[list]) -> dict | None:
    """Read the Tally Bank Book layout supplied by Accounts.

    Its incoming receipt amount is in ``Debit Amount`` (from the bank
    account's perspective), not ``Receipt Amount``. Every BRE row is retained
    separately, and a following ``Ag.Bill No.`` row belongs to the preceding
    BRE row. This preserves multi-invoice vouchers and the bank's transaction
    reference printed in Tally's ``Cheque No.`` column.
    """
    header = next((i for i, row in enumerate(grid[:30])
                   if {"particulars", "chequeno", "debitamount"} <= {_norm(c) for c in row}
                   and ({"date", "voucherdate"} & {_norm(c) for c in row})), None)
    if header is None or "bankbook" not in "".join(_norm(c) for row in grid[:header] for c in row):
        return None

    keys = [_norm(c) for c in grid[header]]
    required = ("type", "number", "particulars", "chequeno", "debitamount")
    if any(name not in keys for name in required) or not ({"date", "voucherdate"} & set(keys)):
        return None
    at = {name: keys.index(name) for name in required}
    at["voucherdate"] = keys.index("voucherdate") if "voucherdate" in keys else keys.index("date")
    at["branch"] = keys.index("brn") if "brn" in keys else None

    title = ""
    for row in grid[:header]:
        for cell in row:
            label = bankparse._clean(cell) if cell is not None else ""
            if label and bank_code(label):
                # Prefer the account-name line (e.g. "ICICI BANK-A/C-...") over
                # the report heading which also contains the word Bank Book.
                # Some account headings are only "HSBC-..." / "RBL-..."
                # and do not contain the word BANK. The bank token is still
                # authoritative; requiring "BANK" left those ledgers untyped.
                if "BOOK" not in label.upper():
                    title = label
                    break
        if title:
            break
    bank = bank_code(title)
    entries: list[dict] = []
    current: dict | None = None

    def cell(row, index):
        return row[index] if index is not None and index < len(row) else None

    for row in grid[header + 1:]:
        doc_type = str(cell(row, at["type"]) or "").strip().upper()
        party_text = bankparse._clean(cell(row, at["particulars"])) if cell(row, at["particulars"]) is not None else ""
        if doc_type:
            current = None
            # BRE is the Tally Bank Book receipt voucher. Other voucher types
            # (payments, contra, journals, etc.) must not become bank receipts.
            if doc_type != "BRE":
                continue
            number = str(cell(row, at["number"]) or "").strip()
            on = bankparse.to_date(cell(row, at["voucherdate"]))
            amount = bankparse.to_amount(cell(row, at["debitamount"]))
            if not number or not on or amount is None or amount <= 0 or not party_text:
                continue
            cheque = str(cell(row, at["chequeno"]) or "").strip() or None
            branch = str(cell(row, at["branch"]) or "").strip() if at["branch"] is not None else ""
            current = {"bankAccount": title, "bank": bank, "branch": branch, "voucherNo": number,
                       "voucherDate": on, "party": party_text, "kind": _kind(party_text, []),
                       "bills": "", "refs": "", "chequeNo": cheque, "refKey": ref_key(cheque),
                       "amount": float(amount), "cleared": None}
            entries.append(current)
        elif current and party_text:
            bill_match = _BILL.search(party_text)
            if bill_match:
                bill = bill_match.group(1).upper().rstrip(".,;")
                bills = [x for x in (current["bills"].split(", ") if current["bills"] else []) if x]
                if bill not in bills:
                    bills.append(bill)
                refs = sorted({ref for value in bills for ref in INVOICE_REF.findall(value.upper())})
                current["bills"] = ", ".join(bills)
                current["refs"] = ",".join(refs)
                current["kind"] = "BILL"

    if not entries:
        return None
    banks = [title] if title else []
    return {"entries": entries, "payments": 0, "banks": banks}


def parse_ledger(grid: list[list]) -> dict | None:
    """Parse a Tally Bank Book or the older item-wise ERP receipt-voucher report."""
    bank_book = _parse_bank_book(grid)
    if bank_book is not None:
        return bank_book
    header = next((i for i, r in enumerate(grid[:30]) if {"nameoftheparty", "chequeno"} <= {_norm(c) for c in r}), None)
    if header is None:
        return None
    keys = [_norm(c) for c in grid[header]]
    # The two amount columns are headed "Receipt Amount" and "Payment Amount" over two rows; use the row above for which is which.
    above = [_norm(c) for c in grid[header - 1]] if header else []
    at = {"number": next((i for i, k in enumerate(keys) if k.startswith("number")), 1), "date": keys.index("date") if "date" in keys else 2,
          "party": keys.index("nameoftheparty"), "cheque": keys.index("chequeno"),
          "cleared": next((i for i, k in enumerate(keys) if k == "cleared"), None)}
    amounts = [i for i, k in enumerate(keys) if k == "amount"]
    receipt_at = next((i for i, k in enumerate(above) if k == "receipt"), amounts[0] if amounts else None)
    payment_at = next((i for i, k in enumerate(above) if k == "payment"), amounts[1] if len(amounts) > 1 else None)
    if receipt_at is None:
        return None

    def cell(row, i):
        return row[i] if i is not None and i < len(row) else None

    entries, payments, banks, account = [], 0, [], None
    for row in grid[header + 1:]:
        first = str(cell(row, 0) or "").strip()
        if first.startswith("*"):
            if "bank name" in first.lower() and ":" in first:
                account = " ".join(first.split(":", 1)[1].split())
                if account not in banks:
                    banks.append(account)
            continue
        number = str(cell(row, at["number"]) or "").strip()
        on = bankparse.to_date(cell(row, at["date"]))
        if not number or not on:
            continue
        credit = bankparse.to_amount(cell(row, receipt_at))
        if not credit or credit <= 0:
            if bankparse.to_amount(cell(row, payment_at)):
                payments += 1
            continue
        raw = str(cell(row, at["party"]) or "")
        lines = [" ".join(p.split()) for p in re.split(r"\n", _CR.sub("\n", raw)) if p.strip()]
        party = lines[0] if lines else ""
        bills = [m.group(1).upper() for line in lines[1:] for m in _BILL.finditer(line)]
        refs = sorted({r for b in bills for r in INVOICE_REF.findall(b)})
        cheque = " ".join(str(cell(row, at["cheque"]) or "").split())
        cleared = str(cell(row, at["cleared"]) or "").strip().lower()
        entries.append({"bankAccount": account or "", "bank": bank_code(account), "branch": first, "voucherNo": number, "voucherDate": on,
                        "party": party, "kind": _kind(" ".join(lines), bills), "bills": ", ".join(bills), "refs": ",".join(refs),
                        "chequeNo": cheque or None, "refKey": ref_key(cheque) or None, "amount": credit,
                        "cleared": True if cleared == "yes" else (False if cleared == "no" else None)})
    return {"entries": entries, "payments": payments, "banks": banks}


def _dedupe_key(e: dict) -> str:
    """Tally can repeat a voucher number/date for each bill line; retain distinct references."""
    return hashlib.sha1("|".join([_squash(e["bank"]), e["voucherNo"], e["voucherDate"].isoformat(),
                                  f'{e["amount"]:.2f}', _squash(e.get("party")), _squash(e.get("refKey")),
                                  _squash(e.get("refs"))]).encode()).hexdigest()


def _account_key(e: dict) -> str:
    return hashlib.sha1("|".join([e["bankAccount"], e["voucherNo"], e["voucherDate"].isoformat(),
                                  f'{e["amount"]:.2f}', _squash(e.get("party")), _squash(e.get("refKey")),
                                  _squash(e.get("refs"))]).encode()).hexdigest()


def _legacy_dedupe_key(e: dict) -> str:
    """Pre-upgrade identity, kept for idempotence with already-imported legacy vouchers."""
    return hashlib.sha1("|".join([_squash(e["bank"]), e["voucherNo"], e["voucherDate"].isoformat(), f'{e["amount"]:.2f}']).encode()).hexdigest()


def _legacy_account_key(e: dict) -> str:
    return hashlib.sha1("|".join([e["bankAccount"], e["voucherNo"], e["voucherDate"].isoformat(), f'{e["amount"]:.2f}']).encode()).hexdigest()


def _save_entries(db, user, entries: list[dict], source: str) -> tuple[int, int, int, list[str]]:
    """Insert vouchers not seen before; for those already stored only the Cleared flag can change.
    Returns (new, already stored, repeated inside the file, voucher numbers ignored as duplicates)."""
    keyed, repeated, ignored = {}, 0, []
    for e in entries:
        k = _dedupe_key(e)
        if k in keyed:
            repeated += 1                                           # the same voucher twice in one file is one voucher
            ignored.append(e["voucherNo"])
        keyed[k] = e
    alt: dict[str, str] = {}
    legacy_groups: dict[str, set[str]] = {}
    legacy_account_groups: dict[str, set[str]] = {}
    for k, e in keyed.items():
        alt[_account_key(e)] = k
        legacy_groups.setdefault(_legacy_dedupe_key(e), set()).add(k)
        legacy_account_groups.setdefault(_legacy_account_key(e), set()).add(k)
    # Only use a legacy key when it uniquely identifies one current row. A
    # Tally voucher can legitimately repeat the old bank/no/date/amount tuple
    # for separate bill references; collapsing those would lose allocations.
    for legacy, values in legacy_groups.items():
        if len(values) == 1:
            alt[legacy] = next(iter(values))
    for legacy, values in legacy_account_groups.items():
        if len(values) == 1:
            alt[legacy] = next(iter(values))
    found = _rows(db, f'SELECT "dedupeKey" AS k, id, cleared FROM {LEDGER} WHERE "dedupeKey" = ANY(:keys)', {"keys": list(keyed) + list(alt)})
    existing = {alt.get(r["k"], r["k"]): r for r in found}
    new = 0
    for key, e in keyed.items():
        old = existing.get(key)
        if old:
            ignored.append(e["voucherNo"])
            if e["cleared"] is not None and old["cleared"] != e["cleared"]:
                db.execute(text(f'UPDATE {LEDGER} SET cleared=:c WHERE id=:id'), {"c": e["cleared"], "id": old["id"]})
            continue
        db.execute(text(f'''INSERT INTO {LEDGER} (id,"dedupeKey",bank,"bankAccount",branch,"voucherNo","voucherDate",party,kind,bills,refs,"chequeNo","refKey",
                amount,cleared,"sourceFile","uploadedByName") VALUES (:id,:key,:bank,:acct,:branch,:no,:d,:party,:kind,:bills,:refs,:chq,:rk,:amt,:cl,:src,:by)'''),
                   {"id": _id(), "key": key, "bank": e["bank"], "acct": e["bankAccount"], "branch": e["branch"], "no": e["voucherNo"], "d": e["voucherDate"],
                    "party": e["party"], "kind": e["kind"], "bills": e["bills"], "refs": e["refs"], "chq": e["chequeNo"], "rk": e["refKey"],
                    "amt": e["amount"], "cl": e["cleared"], "src": source, "by": user.get("name")})
        new += 1
    return new, len(keyed) - new, repeated, ignored


def _squash(value) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _reference_matches(key: str, credit: dict) -> bool:
    """Compare a ledger reference with complete bank reference tokens.

    Substring matching made a cheque such as 8539 match an unrelated reference
    containing 1085390. Compare normalized complete tokens instead, while
    stripping leading zeroes from numeric cheque references.
    """
    if not key:
        return False
    explicit = (credit.get("utr"), credit.get("ref"), credit.get("txn"))
    for value in explicit:
        if not value:
            continue
        tokens = re.findall(r"[A-Z0-9]+", str(value).upper())
        if ref_key(value) == key or any(ref_key(token) == key for token in tokens):
            return True
    narration_tokens = re.findall(r"[A-Z0-9]+", str(credit.get("particulars") or "").upper())
    return any(ref_key(token) == key for token in narration_tokens)


def _pair(db) -> int:
    """Pair every voucher without a credit to one. A credit takes vouchers up to its own amount (a payer's one transfer can be booked as
    several vouchers under the same reference). Returns how many vouchers were paired now."""
    waiting = _rows(db, f'''SELECT id, bank, "voucherDate" AS d, party, amount, "refKey" AS rk, "chequeNo" AS chq FROM {LEDGER}
            WHERE "receiptId" IS NULL ORDER BY "voucherDate", "voucherNo"''')
    if not waiting:
        return 0
    lo = min(w["d"] for w in waiting) - timedelta(days=WINDOW_AFTER)
    hi = max(w["d"] for w in waiting) + timedelta(days=WINDOW_BEFORE)
    credits = _rows(db, f'''SELECT r.id, r.bank, r."receiptDate" AS d, r.amount, r.utr, r."bankRef" AS ref, r.particulars,
                   r."companyName" AS company, r."customerName" AS cname,
                   COALESCE((SELECT string_agg(DISTINCT sl."txnId", ' ')
                       FROM {LINE} sl WHERE sl.bank=r.bank AND sl."lineDate"=r."receiptDate"
                         AND sl.direction='CR' AND sl.deposit=r.amount AND sl.particulars=r.particulars
                         AND sl."txnId" IS NOT NULL), '') AS txn
            FROM {RECEIPT} r WHERE r.excluded=false AND r."receiptDate" BETWEEN :lo AND :hi''', {"lo": lo, "hi": hi})
    for c in credits:
        # In ICICI's Bank Book, Tally puts the bank's "Tran. Id" in its
        # "Cheque No." column. It is neither the UTR nor normally in the
        # narration, but it is preserved on statement_line.txnId.
        c["blob"] = _squash(f'{c["utr"]} {c["ref"]} {c["particulars"]} {c["txn"]}')
        c["names"] = {name_key(c["company"]), name_key(c["cname"])} - {""}
        c["left"] = float(c["amount"])
    by_receipt: dict[str, int] = {}
    paired: set[str] = set()
    done = 0

    def fits(w, c):
        return (not w["bank"] or not bank_code(c["bank"]) or bank_code(c["bank"]) == w["bank"]) and -WINDOW_AFTER <= (w["d"] - c["d"]).days <= WINDOW_BEFORE

    def take(w, c, how):
        nonlocal done
        c["left"] -= float(w["amount"])
        by_receipt[c["id"]] = by_receipt.get(c["id"], 0) + 1
        paired.add(w["id"])
        db.execute(text(f'UPDATE {LEDGER} SET "receiptId"=:r, "matchNote"=:n, "matchedAt"=now() WHERE id=:id'), {"r": c["id"], "n": how, "id": w["id"]})
        done += 1

    # 1. the voucher's cheque / UTR number is printed on the credit, and the amounts agree
    for w in waiting:
        key = w["rk"]
        if not key or len(key) < 4 or not any(ch.isdigit() for ch in key):      # a name that overflowed into the cheque column is no reference
            continue
        hits = [c for c in credits if fits(w, c) and _reference_matches(key, c)
                and float(w["amount"]) <= c["left"] + AMOUNT_TOLERANCE]
        exact = [c for c in hits if abs(c["left"] - float(w["amount"])) <= AMOUNT_TOLERANCE] or hits
        if len(exact) == 1:
            take(w, exact[0], "Cheque / UTR number and amount")
    # 2. No usable reference: use the unique credit for this bank/date/party.
    # A single incoming bank credit is often split into several BRE bill lines
    # in Tally. Allow those lines to consume the same credit incrementally;
    # never choose when two credits for the same party/date remain possible.
    for w in (w for w in waiting if w["id"] not in paired):
        mine = name_key(w["party"])
        hits = [c for c in credits if fits(w, c) and float(c["left"]) + AMOUNT_TOLERANCE >= float(w["amount"])
                and mine and mine in c["names"]]
        exact = [c for c in hits if abs(float(c["left"]) - float(w["amount"])) <= AMOUNT_TOLERANCE]
        chosen = exact[0] if len(exact) == 1 else (hits[0] if not exact and len(hits) == 1 else None)
        if chosen:
            take(w, chosen, "Unique bank, date, party and remaining amount")
    return done


def _squash(value) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(value or "").upper())


def _learn_payer(db, user, receipt, vouchers, exact, customers, index, aliases, parties) -> None:
    """When a voucher is tied to a credit by its bank reference, remember that this payer is that customer."""
    if receipt["excluded"]:
        return
    narration = _squash(f'{receipt["utr"] or ""}|{receipt["particulars"]}')
    named = {v["party"] for v in vouchers if v["party"] and len(_squash(v["chq"])) >= 6 and _squash(v["chq"]) in narration}
    if len(named) != 1:
        return
    party = named.pop()
    owner = exact.get(party.casefold()) or _identify(party, party, customers, index, aliases, parties)
    if owner:
        utrflow.learn_sender(db, user, dict(receipt), owner["id"])


def _judge(db, user) -> dict:
    """For every receipt that has vouchers: UPDATED (Sales' invoices agree with the voucher), CHECK (they do not), BOOKED (not mapped yet)."""
    out = {"UPDATED": 0, "CHECK": 0, "BOOKED": 0}
    rows = _rows(db, f'''SELECT r.id, r.status, r."salespersonStatus" AS sp, r."customerKey" AS ck, r."invoiceRefs" AS refs, r."allocatedInvoiceId" AS alloc,
            r."onAccount" AS on_account, r."paymentKind" AS payment_kind,
            r.amount, r.excluded, r.overridden, r.particulars, r.utr, r."companyName" AS company, r.bank,
            (SELECT array_agg(DISTINCT upper(a."invoiceNumber")) FROM {ALLOCATION} a WHERE a."receiptId"=r.id) AS mapped
        FROM {RECEIPT} r WHERE r.id IN (SELECT DISTINCT "receiptId" FROM {LEDGER} WHERE "receiptId" IS NOT NULL)''')
    customers, index, salesman_by_customer = _customer_context(db)
    aliases, parties = load_aliases(db), party_rules.load_parties(db)
    exact = {c["name"].casefold(): c for c in customers}
    for r in rows:
        vouchers = _rows(db, f'SELECT id, party, kind, refs, bills, "voucherNo" AS no, "chequeNo" AS chq FROM {LEDGER} WHERE "receiptId"=:r', {"r": r["id"]})
        _learn_payer(db, user, r, vouchers, exact, customers, index, aliases, parties)
        booked = sorted({x for v in vouchers for x in (v["refs"] or "").split(",") if x})
        numbers = ", ".join(sorted({v["no"] for v in vouchers}))
        mapped = list(r["mapped"] or [])
        # Sales can confirm ON ACC with the ✓, while Accounts may also use the
        # direct "Mark ON ACC" action (status=APPROVED, no Sales tick). Both are
        # explicit business decisions and should not sit forever as BOOKED.
        if (r["sp"] == "ACCEPTED" or r["status"] == "APPROVED") and not mapped and r["on_account"]:
            if booked:
                # Sales explicitly parked the receipt ON ACC, but Accounts'
                # Bank Book assigns it to bills. This is a real disagreement,
                # not a receipt waiting for Sales to map invoices.
                state, note = "CHECK", f"Sales marked ON ACC ({r['on_account']}); Accounts booked {', '.join(booked)}"
            else:
                # An ON ACC / advance voucher has no invoice references by
                # design. The paired Bank Book entry is Accounts' confirmation
                # that the receipt reached the customer account; the hold is
                # deliberately retained until a future invoice is knocked off.
                if r["status"] != "APPROVED":
                    db.execute(text(f'''UPDATE {RECEIPT} SET status='APPROVED', "decidedById"=:u, "decidedByName"=:n, "decidedAt"=now() WHERE id=:id'''),
                               {"u": user["id"], "n": f'{user.get("name") or user.get("username")} (ledger ON ACC voucher {numbers})', "id": r["id"]})
                    audit(db, user, "RECONCILIATION_ACCEPTED", f'{r["id"]} confirmed ON ACC by ledger voucher {numbers}')
                state, note = "UPDATED", f"Voucher {numbers} agrees with Sales ON ACC ({r['on_account']}); hold retained until allocated in the books"
        elif r["sp"] == "ACCEPTED" and mapped:
            if r["status"] == "APPROVED":
                state, note = "UPDATED", f"Voucher {numbers}"
            elif booked and set(mapped) <= set(booked):
                db.execute(text(f'''UPDATE {RECEIPT} SET status='APPROVED', "decidedById"=:u, "decidedByName"=:n, "decidedAt"=now() WHERE id=:id'''),
                           {"u": user["id"], "n": f'{user.get("name") or user.get("username")} (ledger voucher {numbers})', "id": r["id"]})
                audit(db, user, "RECONCILIATION_ACCEPTED", f'{r["id"]} updated by ledger voucher {numbers}')
                state, note = "UPDATED", f"Voucher {numbers} names the invoices Sales mapped"
            elif booked:
                state, note = "CHECK", f"Accounts booked {', '.join(booked)}; Sales mapped {', '.join(mapped)}"
            else:
                state, note = "CHECK", f"Booked on account (no bill named); Sales mapped {', '.join(mapped)}"
        else:
            state, note = "BOOKED", f"Voucher {numbers} booked" + (f" against {', '.join(booked)}" if booked else " on account") + "; waiting for Sales to map invoices"
            if not r["excluded"] and not r["overridden"] and r["sp"] != "ACCEPTED" and not r["alloc"]:
                v = next((x for x in vouchers if x["party"]), None)
                hit = None
                if not r["ck"] and v:
                    hit = exact.get(v["party"].casefold()) or _identify(v["party"], v["party"], customers, index, aliases, parties)
                if hit:
                    db.execute(text(f'''UPDATE {RECEIPT} SET "customerKey"=:ck, "customerName"=:cn, salesman=:sm, "customerSource"='LEDGER',
                            "invoiceRefs"=COALESCE(NULLIF(:refs,''), "invoiceRefs") WHERE id=:id'''),
                               {"ck": str(hit["id"]), "cn": hit["name"], "sm": salesman_by_customer.get(str(hit["id"])), "refs": ",".join(booked), "id": r["id"]})
                elif r["ck"] and booked and not r["refs"]:
                    db.execute(text(f'UPDATE {RECEIPT} SET "invoiceRefs"=:refs WHERE id=:id'), {"refs": ",".join(booked), "id": r["id"]})
        db.execute(text(f'UPDATE {LEDGER} SET "matchState"=:s, "matchNote"=:n WHERE "receiptId"=:r'), {"s": state, "n": note, "r": r["id"]})
        out[state] += 1
    db.execute(text(f'''UPDATE {LEDGER} SET "matchState"='INTERNAL', "matchNote"='Transfer between our own accounts' WHERE "receiptId" IS NULL AND kind='TRANSFER' '''))
    db.execute(text(f'''UPDATE {LEDGER} SET "matchState"='UNMATCHED', "matchNote"='No bank credit found yet' WHERE "receiptId" IS NULL AND kind<>'TRANSFER' '''))
    return out


def apply_ledger(db, user) -> dict:
    """Pair vouchers with credits and judge them. Safe to run any number of times (after a ledger or a bank statement upload)."""
    paired = _pair(db)
    return {"paired": paired, **_judge(db, user)}


def _counts(db) -> dict:
    rows = _rows(db, f'SELECT "matchState" AS s, count(*) AS n, COALESCE(sum(amount),0) AS a FROM {LEDGER} GROUP BY 1')
    got = {r["s"]: r for r in rows}
    last = _one(db, f'SELECT max("createdAt") AS t FROM {LEDGER}')
    return {"total": sum(int(r["n"]) for r in rows), "amount": round(sum(_num(r["a"]) for r in rows), 2),
            **{s.lower(): int(got[s]["n"]) if s in got else 0 for s in STATES}, "lastUpload": last["t"].isoformat() if last and last["t"] else None}


def _list(db, limit=5000) -> list[dict]:
    rows = _rows(db, f'''SELECT l.id, l.bank, l."bankAccount" AS account, l."voucherNo" AS no, l."voucherDate" AS d, l.party, l.kind, l.bills, l."chequeNo" AS chq,
            l.amount, l.cleared, l."matchState" AS state, l."matchNote" AS note, l."receiptId" AS rid, r."customerName" AS customer, r."receiptDate" AS rdate
        FROM {LEDGER} l LEFT JOIN {RECEIPT} r ON r.id=l."receiptId" ORDER BY l."voucherDate" DESC, l."voucherNo" DESC LIMIT :n''', {"n": limit})
    return [{"id": r["id"], "bank": r["account"] or r["bank"], "voucherNo": r["no"], "date": r["d"].isoformat(), "party": r["party"],
             "kind": r["kind"], "bills": r["bills"] or "", "chequeNo": r["chq"] or "", "amount": _num(r["amount"]),
             "cleared": r["cleared"], "state": r["state"], "note": r["note"] or "", "customer": r["customer"] or "",
             "creditDate": r["rdate"].isoformat() if r["rdate"] else None} for r in rows]


@router.get("/reconciliation/upload/ledger")
def get_ledger(db: Session = Depends(get_db), user=Depends(_require_user)):
    _require_accounts(user)
    return {"counts": _counts(db), "entries": _list(db)}


@router.post("/reconciliation/upload/ledger")
def upload_ledger(files: list[UploadFile] = File(...), db: Session = Depends(get_db), user=Depends(_require_user)):
    """One or more ERP ledger files. Re-uploading the same or an overlapping file adds nothing twice."""
    _upload_accounts(user)
    from apps.uploads.routes import _read_spreadsheet_raw
    # A Tally Bank Book also contains the cheque register evidence. Import its
    # six-digit instruments while we are already reading the Bank Book; the
    # separate Cheque Entries upload remains available for standalone files.
    from apps.reconciliation.cheques import parse_cheques, _save_entries as save_cheque_entries, cheque_type as infer_cheque_type

    reports, read, new, same, within, payments, total = [], 0, 0, 0, 0, 0, 0
    cheque_found: list[dict] = []
    for f in files:
        content = f.file.read()
        total += len(content)
        if total > 40 * 1024 * 1024:
            raise HTTPException(400, "The upload is too large.")
        name, found, banks = f.filename or "ledger", [], []
        try:
            for _sheet, grid in _read_all_sheets(name, content, _read_spreadsheet_raw):
                parsed = parse_ledger(grid)
                if parsed:
                    found += parsed["entries"]
                    payments += parsed["payments"]
                    banks += [b for b in parsed["banks"] if b not in banks]
                    is_bank_book = "bankbook" in "".join(_norm(c) for row in grid[:30] for c in row)
                    if is_bank_book:
                        registered = parse_cheques(grid, infer_cheque_type(_sheet) or infer_cheque_type(name))
                        if registered:
                            cheque_found.extend({**e, "file": name} for e in registered)
        except HTTPException:
            raise
        except Exception:
            reports.append({"file": name, "vouchers": 0, "message": "The file could not be read."})
            continue
        if not found:
            reports.append({"file": name, "vouchers": 0, "message": "No receipt vouchers found. Upload a Tally Bank Book (BRE rows with Date, P a r t i c u l a r s, Cheque No. and Debit Amount) or the older ERP report 'Item Wise Bank Statement Data'."})
            continue
        added, kept, repeated, ignored = _save_entries(db, user, found, name)
        read, new, same, within = read + len(found), new + added, same + kept, within + repeated
        reports.append({"file": name, "vouchers": len(found), "new": added, "alreadyThere": kept, "repeatedInFile": repeated,
                        "duplicates": ignored[:30], "banks": banks, "message": None})
    if not read:
        raise HTTPException(400, " ".join(f"{r['file']}: {r['message']}" for r in reports))
    cheque_added, cheque_paired = save_cheque_entries(db, user, cheque_found) if cheque_found else (0, 0)
    result = apply_ledger(db, user)
    audit(db, user, "LEDGER_UPLOAD", f"{read} vouchers read, {new} new, {same} already stored, {within} repeated in the file; "
          f"{cheque_added} cheque register entries added, {cheque_paired} cheques paired; "
          f"{result['UPDATED']} receipts updated, {result['CHECK']} to check")
    bump_version(db)
    db.commit()
    return {"files": reports, "read": read, "new": new, "alreadyThere": same, "repeatedInFile": within, "paymentsIgnored": payments,
            "chequeRegisterAdded": cheque_added, "chequeCreditsPaired": cheque_paired, "result": result,
            "counts": _counts(db), "entries": _list(db)}


@router.post("/reconciliation/upload/ledger/rematch")
def rematch_ledger(db: Session = Depends(get_db), user=Depends(_require_user)):
    """Pair vouchers again, e.g. after a bank statement that arrived later."""
    _require_accounts(user)
    result = apply_ledger(db, user)
    bump_version(db)
    db.commit()
    return {"result": result, "counts": _counts(db), "entries": _list(db)}
