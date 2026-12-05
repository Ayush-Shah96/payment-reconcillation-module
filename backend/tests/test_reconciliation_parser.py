"""Unit tests for the bank-statement parser. No database needed.

Run from the backend folder:  python tests/test_reconciliation_parser.py
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from decimal import Decimal
from datetime import date
from apps.reconciliation.parser import extract_company, name_key, match_customer, parse_statement_rows, invoice_refs

CASES = {
    "RTGS Cr-HDFC0000240-BURAKIA INDUSTRIES LIMITE-CHEMNINE LLP-HDFCR52026100166016566": "BURAKIA INDUSTRIES LIMITE",
    "NEFT Cr-KKBK0000958-RAMESH AND COMPANY-CHEMNINE LLP-KKBKH26274684125": "RAMESH AND COMPANY",
    "NEFT Cr-ICIC0SF0002-HP ADHESIVES LIMITED-ChemnineLLP-IN42627954489603": "HP ADHESIVES LIMITED",
    "RTGS/ICICH26281507122/KIRAN CHEMICALS/ICIC/000011": "KIRAN CHEMICALS",
    "NEFT/IN42627657360037/OM TEX FLOCHEM PRIVATE LIMIT": "OM TEX FLOCHEM PRIVATE LIMIT",
    "RTGS-HDFCR52026100768628946-GUJNARMADAVALLEYFERTANDCHEMLTD-00680110000020-HDFC0000240": "GUJNARMADAVALLEYFERTANDCHEMLTD",
    "CMS/ ASIAN PAINTS LTD/ASIAN PAINTS LTD": "ASIAN PAINTS LTD",
    "VIRCHOW LABORATORIES LTD - CHEQUE": "VIRCHOW LABORATORIES LTD",
    "URMI CHEMICALS TFR+ H04210,H04137 H03914": "URMI CHEMICALS",
    "FUNDS TRANSFER FROM METRO CHEM CORPORATION": "METRO CHEM CORPORATION",
    "IFT-MAHAN DYE CHEM-FCM-261003PG9K1B": "MAHAN DYE CHEM",
    "/50200039864209 SHUBHAM CHEMICALS SOLVENTS LTD 2026/10/01 121748 HDFC100166157771": "SHUBHAM CHEMICALS SOLVENTS LTD",
    "/6511574764 CREDENCECHEM KKBKR22026100125075252 -CREDENCEC CREDENCE CHEM PRIVATE LIMITED 2026/10/01 122055": "CREDENCE CHEM PRIVATE LIMITED",
    "AXISCN1493512662 ALKYL AMINES CHEMICALS LTD  CHEMN": "ALKYL AMINES CHEMICALS LTD",
}

def test_names():
    for narration, expected in CASES.items():
        got, _rule = extract_company(narration)
        assert got == expected, (narration, got, expected)

def test_loan_rows_have_no_company():
    assert extract_company("GCP/FSC/LOANREL 11505122 26100600DM5S 26100605KYYZYZ") == (None, None)

def test_name_keys_match_across_spellings():
    assert name_key("MRFCORPLIMITED") == name_key("MRF CORP LIMITED") == "MRFCORP"
    assert name_key("MSN PHARMACHEM PVT.LTD.") == name_key("M S N PHARMACHEM PRIVATE") == "MSNPHARMACHEM"

def test_customer_match_including_truncated_names():
    customers = [{"id": "c1", "name": "HWATSI CHEMICAL PRIVATE LIMITED", "_key": name_key("HWATSI CHEMICAL PRIVATE LIMITED")},
                 {"id": "c2", "name": "SUN PHARMACEUTICAL INDUSTRIES LIMITED", "_key": name_key("SUN PHARMACEUTICAL INDUSTRIES LIMITED")}]
    index = {c["_key"]: c for c in customers}
    assert match_customer("HWATSI CHEMICAL PRIVATE LIMI", customers, index)["id"] == "c1"
    assert match_customer("SUN PHARMACEUTICAL INDUST", customers, index)["id"] == "c2"
    assert match_customer("SOMEONE ELSE", customers, index) is None

def test_company_master_resolves_gujarat_narmada_bank_abbreviation():
    from apps.reconciliation.parser import company_reference_names
    customers = [{"id": "gnfc", "name": "GUJARAT NARMADA VALLEY FERTILIZERS AND CHEMICALS LIMITED",
                  "_key": name_key("GUJARAT NARMADA VALLEY FERTILIZERS AND CHEMICALS LIMITED")}]
    index = {customers[0]["_key"]: [customers[0]]}
    extracted, _rule = extract_company(
        "RTGS-HDFCR52026101572216187-GUJNARMADAVALLEYFERTANDCHEMLTD-00680110000020-HDFC0000240"
    )
    match = match_customer(extracted, customers, index, company_reference_names())
    assert match is not None
    assert match["id"] == "gnfc"
    assert match["_matchMethod"] in {"company_master", "company_master_alias"}


def test_company_master_does_not_guess_between_similar_customers():
    from apps.reconciliation.parser import company_reference_names
    customers = [
        {"id": "a", "name": "MEGHMANI ORGANICS LIMITED", "_key": name_key("MEGHMANI ORGANICS LIMITED")},
        {"id": "b", "name": "MEGHMANI INDUSTRIES LIMITED", "_key": name_key("MEGHMANI INDUSTRIES LIMITED")},
    ]
    index = {}
    for customer in customers:
        index.setdefault(customer["_key"], []).append(customer)
    assert match_customer("MEGHMANI", customers, index, company_reference_names()) is None

def test_refs_and_rows():
    assert invoice_refs("URMI CHEMICALS TFR+ H04210,H04137,H03914") == ["H03914", "H04137", "H04210"]
    rows = [["BANK", "Date", "Particulars", "UTR", "AMT", "IN CR", "Month", "Weekly", "TYPE"],
            ["YES", date(2026, 10, 1), "VIRCHOW LABORATORIES LTD - CHEQUE", None, 3687429, 0.3687429, "Oct", "w", "REGULAR"],
            ["YES", date(2026, 10, 1), "VIRCHOW LABORATORIES LTD - CHEQUE", None, 3687429, 0.3687429, "Oct", "w", "REGULAR"],
            [None, None, None, None, 3687429, None, None, None, None]]
    receipts, report = parse_statement_rows(rows)
    assert len(receipts) == 2 and report["skippedNoDate"] == 1
    assert receipts[0]["amount"] == Decimal("3687429.00")

if __name__ == "__main__":
    for fn in [test_names, test_loan_rows_have_no_company, test_name_keys_match_across_spellings,
               test_customer_match_including_truncated_names,
               test_company_master_resolves_gujarat_narmada_bank_abbreviation,
               test_company_master_does_not_guess_between_similar_customers,
               test_refs_and_rows]:
        fn(); print("PASS", fn.__name__)
    print("all parser tests passed")
