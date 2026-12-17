"""Telling a portfolio movement apart from household spending.

A broker's cash account is a CHECKING account - money sits there and a card
spends it - so every debit on it counted as spending. Measured on a real
instance: one month showed 8 EUR of spending on the actual bank account
against -2 000 EUR on the brokerage account, almost all of it two share
purchases, which made "reste à vivre" describe nothing. Across its whole
history, 323 of the rows the app asked the user to categorise were orders.

The account cannot simply be excluded: the same one carries 293 rows of real
card spending (supermarkets, restaurants), so the line has to be drawn per
transaction.
"""

import sync_tr
from sync_tr import is_securities_movement


def test_recognises_a_trade_from_trade_republics_own_event_type():
    assert is_securities_movement({"eventType": "TRADE_INVOICE"}, "Ferrari - Kauforder")
    assert is_securities_movement({"eventType": "SAVINGS_PLAN_EXECUTED"}, "whatever")


def test_recognises_todays_event_types_whatever_the_labels_language():
    """v2.24: the names a live timeline carries now were caught only by their
    German label - a purchase labelled in French would have been spending."""
    for event in (
        "TRADING_TRADE_EXECUTED",
        "TRADING_SAVINGSPLAN_EXECUTED",
        "PEA_DEPOSIT_DEBIT",
        "PEA_SAVINGS_PLAN_PAY_IN",
        "SAVEBACK_AGGREGATE",
        "PRIVATE_MARKET_FUND_TRADE_EXECUTED",
        "DIVIDEND_REINVESTMENT_TRADE_EXECUTED",
    ):
        assert is_securities_movement({"eventType": event}, "Core MSCI World - Ordre d'achat"), event


def test_recognises_the_next_rename_of_the_same_families():
    for event in ("TRADING_ORDER_FILLED", "PEA_WITHDRAWAL", "CRYPTO_TRADE_EXECUTED", "SAVINGSPLAN_RUN", "SAVEBACK_PAYOUT"):
        assert is_securities_movement({"eventType": event}, "x"), event
    # Spending, transfers, interest and dividends stay out.
    for event in ("CARD_TRANSACTION", "BANK_TRANSACTION_INCOMING", "BANK_TRANSACTION_OUTGOING", "INTEREST_PAYOUT", "CREDIT", "CARD_REFUND"):
        assert not is_securities_movement({"eventType": event}, "Boulangerie"), event


def test_recognises_a_trade_from_its_label_when_no_event_type_is_present():
    """The only signal rows already stored carry - eventType was never
    captured for them, and a re-sync will not revisit a syncId it knows."""
    for label in (
        "Ferrari - Kauforder",
        "Air Liquide - Verkaufsorder",
        "Bitcoin - Sparplan ausgeführt",
        "Bitcoin - Saveback",
        "MSCI World Swap PEA EUR (Acc) - PEA",
    ):
        assert is_securities_movement({}, label), label


def test_real_card_spending_on_the_same_account_is_not_a_securities_movement():
    """Every one of these is a real row from the brokerage account of a live
    instance. Misclassifying them would hide genuine spending."""
    for label in (
        "Amazon",
        "Burger King",
        "Welbee's Supermarket",
        "Marrobbio Restaurant",
        "The Pub Knokke-Heist",
        "Google One",
    ):
        assert not is_securities_movement({}, label), label


def test_transfers_are_not_securities_movements():
    """They have their own mechanism - see internal-transfer detection."""
    assert not is_securities_movement({}, "M JEAN DUPONT - Fertig")
    assert not is_securities_movement({"eventType": "ACCOUNT_TRANSFER_INCOMING"}, "M JEAN DUPONT - Fertig")


def test_dividends_and_interest_stay_in_the_budget():
    """Deliberate: they are real income the user may want counted, and are
    separately recordable as an IncomeEvent."""
    assert not is_securities_movement({"eventType": "INTEREST_PAYOUT"}, "Zinsen")
    assert not is_securities_movement({}, "Apple - Bardividende")


def test_an_unknown_event_type_falls_back_to_the_label():
    """TR has already changed its vocabulary under this project once, so an
    unrecognised event type must not silently disable the classification."""
    assert is_securities_movement({"eventType": "SOMETHING_NEW"}, "Ferrari - Kauforder")
    assert not is_securities_movement({"eventType": "SOMETHING_NEW"}, "Burger King")


def test_timeline_item_keeps_the_banks_own_event_type():
    """The field that tells a card payment from a transfer.

    The mapper read the title and the amount and discarded eventType, so the
    internal-transfer matcher had only amount and date to go on and paired a
    105 EUR card payment with an unrelated 105 EUR incoming transfer two days
    later. Kept raw: the vocabulary is Trade Republic's and has changed under
    this project before, so mapping it onto an enum of our own would silently
    misfile whatever it did not recognise.
    """
    resolved = sync_tr._timeline_item_to_transaction(
        {
            "id": "abc",
            "timestamp": "2026-06-05T10:00:00.000+0000",
            "title": "Crous",
            "amount": {"value": -105.0},
            "eventType": "CARD_SUCCESSFUL_TRANSACTION",
        }
    )
    assert resolved is not None
    assert resolved["source_event_type"] == "CARD_SUCCESSFUL_TRANSACTION"


def test_timeline_item_without_an_event_type_is_null_not_empty():
    """Null is what every other source carries, and the transfer pool admits
    it - the exclusion narrows where there is evidence rather than demanding
    evidence to enter."""
    resolved = sync_tr._timeline_item_to_transaction(
        {"id": "abc", "timestamp": "2026-06-05T10:00:00.000+0000", "title": "x", "amount": {"value": 5.0}}
    )
    assert resolved is not None
    assert resolved["source_event_type"] is None
