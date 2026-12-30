import logging

import pytest

import redaction
from db import write_sync_log


@pytest.fixture(autouse=True)
def _empty_registry(monkeypatch):
    monkeypatch.setattr(redaction, "_secrets", set())


def test_a_registered_value_is_masked_raw_and_url_encoded():
    redaction.register("p@ss word", "12345678")
    text = "GET /login?u=12345678&p=p%40ss%20word&q=p%40ss+word failed for p@ss word"
    assert redaction.redact(text) == "GET /login?u=***&p=***&q=*** failed for ***"


def test_a_short_value_and_a_missing_one_change_nothing():
    redaction.register("1234", "", None)
    assert redaction.redact("balance 1234.00") == "balance 1234.00"


def test_a_traceback_is_masked_too():
    redaction.register("hunter2hunter2")
    try:
        raise ValueError("https://bank.example/?pwd=hunter2hunter2")
    except ValueError:
        import sys

        record = logging.LogRecord("x", logging.ERROR, __file__, 1, "sync failed", None, sys.exc_info())
    out = redaction.RedactingFormatter().format(record)
    assert "ValueError" in out
    assert "hunter2" not in out


def test_the_sync_log_never_stores_one(monkeypatch):
    redaction.register("hunter2hunter2")
    rows = []

    class Cur:
        def execute(self, _sql, params):
            rows.append(params)

    monkeypatch.setattr("db._sync_log_owner", lambda *_a: None)
    write_sync_log(Cur(), "woob:x", "error", "bad login hunter2hunter2")
    write_sync_log(Cur(), "woob:x", "success")
    assert [r[3] for r in rows] == ["bad login ***", None]
