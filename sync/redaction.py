"""Keeps bank credentials out of the logs and of the SyncLog table.

A Woob module is code this project does not write: one that puts a login, a
password or a code in a URL would have it printed by the first exception that
quotes the request. The values a connection uses are registered here before any
module runs, and masked in the two places text leaves this process: the log
formatter and db.write_sync_log.
"""

import logging
from urllib.parse import quote, quote_plus

MASK = "***"

# Shorter values are left alone: a 4-digit code would also match amounts and
# dates, and each mask would then point at it instead of hiding it.
_MIN_LENGTH = 6

_secrets: set[str] = set()


def register(*values) -> None:
    for value in values:
        if isinstance(value, str) and len(value) >= _MIN_LENGTH:
            _secrets.update((value, quote(value, safe=""), quote_plus(value)))


def redact(text: str) -> str:
    # Longest first, so a secret containing another is masked whole.
    for secret in sorted(_secrets, key=len, reverse=True):
        text = text.replace(secret, MASK)
    return text


class RedactingFormatter(logging.Formatter):
    """Formats a record, traceback included, then masks what is registered."""

    def format(self, record: logging.LogRecord) -> str:
        return redact(super().format(record))
