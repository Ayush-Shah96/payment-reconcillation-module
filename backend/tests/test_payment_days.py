"""Unit tests for conservative Excel-to-customer payment-delay matching."""
from apps.analytics.payment_days import (
    DEFAULT_DELAY_DAYS,
    build_excel_delay_index,
    resolve_customer_delay_profiles,
)


def test_unique_excel_customer_name_matches_case_and_punctuation_insensitively():
    customers = [{"id": "c1", "name": "Alpha Traders Pvt. Ltd."}]
    excel = [{"customerName": "ALPHA TRADERS PVT LTD", "averageDaysToPay": 7.4}]

    profiles, diagnostics = resolve_customer_delay_profiles(customers, excel)

    assert profiles["c1"]["averageDaysToPay"] == 7.4
    assert profiles["c1"]["source"] == "excel"
    assert profiles["c1"]["matchReason"] == "excel"
    assert diagnostics["customersMatchedToExcel"] == 1



def test_common_legal_suffix_variants_match_without_fuzzy_matching():
    customers = [{"id": "c1", "name": "Meghmani Organics Limited"}]
    excel = [{"customerName": "MEGHMANI ORGANICS LTD.", "averageDaysToPay": 12.5}]

    profiles, _ = resolve_customer_delay_profiles(customers, excel)

    assert profiles["c1"]["averageDaysToPay"] == 12.5
    assert profiles["c1"]["source"] == "excel"

def test_identical_duplicate_excel_values_are_safe_to_use():
    excel = [
        {"customerName": "Alpha Traders", "averageDaysToPay": 7},
        {"customerName": "ALPHA TRADERS", "averageDaysToPay": 7.0},
    ]

    resolved, conflicts, diagnostics = build_excel_delay_index(excel)

    assert resolved["alphatraders"] == 7.0
    assert "alphatraders" not in conflicts
    assert diagnostics["duplicateExcelNames"] == 1
    assert diagnostics["conflictingExcelNames"] == 0


def test_conflicting_duplicate_excel_values_use_default_not_average():
    customers = [{"id": "c1", "name": "Alpha Traders"}]
    excel = [
        {"customerName": "Alpha Traders", "averageDaysToPay": 5},
        {"customerName": "ALPHA TRADERS", "averageDaysToPay": 20},
    ]

    profiles, diagnostics = resolve_customer_delay_profiles(customers, excel)

    assert profiles["c1"]["averageDaysToPay"] == DEFAULT_DELAY_DAYS
    assert profiles["c1"]["source"] == "default"
    assert profiles["c1"]["matchReason"] == "conflicting_excel_duplicates"
    assert diagnostics["customersWithConflictingExcelRows"] == 1


def test_ambiguous_database_customer_name_uses_default():
    customers = [
        {"id": "c1", "name": "Alpha Traders"},
        {"id": "c2", "name": "ALPHA-TRADERS"},
    ]
    excel = [{"customerName": "Alpha Traders", "averageDaysToPay": 8}]

    profiles, diagnostics = resolve_customer_delay_profiles(customers, excel)

    assert profiles["c1"]["averageDaysToPay"] == DEFAULT_DELAY_DAYS
    assert profiles["c2"]["averageDaysToPay"] == DEFAULT_DELAY_DAYS
    assert profiles["c1"]["matchReason"] == "ambiguous_database_name"
    assert diagnostics["customersWithAmbiguousDatabaseNames"] == 2


def test_missing_invalid_and_zero_values_are_handled_explicitly():
    customers = [
        {"id": "c1", "name": "Zero Day Customer"},
        {"id": "c2", "name": "Missing Customer"},
        {"id": "c3", "name": "Negative Customer"},
        {"id": "c4", "name": "Nan Customer"},
        {"id": "c5", "name": "Overflow Customer"},
    ]
    excel = [
        {"customerName": "Zero Day Customer", "averageDaysToPay": 0},
        {"customerName": "Negative Customer", "averageDaysToPay": -2},
        {"customerName": "Nan Customer", "averageDaysToPay": "NaN"},
        {"customerName": "Overflow Customer", "averageDaysToPay": 1e308},
    ]

    profiles, _ = resolve_customer_delay_profiles(customers, excel)

    assert profiles["c1"]["averageDaysToPay"] == 0
    assert profiles["c1"]["source"] == "excel"
    for customer_id in ("c2", "c3", "c4", "c5"):
        assert profiles[customer_id]["averageDaysToPay"] == DEFAULT_DELAY_DAYS
        assert profiles[customer_id]["source"] == "default"
