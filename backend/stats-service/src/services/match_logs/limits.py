"""Upload-time checks on a match log's bytes: one message, every enforcement path."""

import csv
import re

MATCH_NOT_FINISHED_MESSAGE = "Match is not finished yet: the log has no match_end event"
#: The cells after the type of the row our lobby code writes once: match time, script version, match number.
_LOBBY_MATCH_ROW = re.compile(rb"^[^,\r\n]*,[ \t]*owt_match[ \t]*,(.*)", re.MULTILINE)


def max_base64_length(max_bytes: int) -> int:
    """The longest base64 text that can decode to ``max_bytes``: checked before decoding, so an oversized payload is
    refused without materializing its bytes."""
    return (max_bytes // 3 + 1) * 4


def match_log_oversize_message(nbytes: int, max_bytes: int, *, filename: str | None = None) -> str | None:
    if nbytes <= max_bytes:
        return None
    who = f"Log file {filename}" if filename else "Log file"
    return f"{who} exceeds the maximum size of {max_bytes} bytes"


def match_log_finished(content: bytes) -> bool:
    """Whether a Workshop log carries its ``match_end`` row.

    The Workshop decoder fails an unfinished log anyway; checking at upload turns a log that is still being
    written into an immediate per-file error instead of a stored object and a doomed parse job. The browser
    auto-uploader relies on that answer to keep waiting.
    """
    lines = content.decode("utf-8", errors="replace").splitlines()
    return any(len(row) > 2 and row[1].strip() == "match_end" for row in csv.reader(lines))


def lobby_match_number(content: bytes) -> int | None:
    """The match number (``encounter.id``) our lobby code wrote into the log, or ``None``. The file's claim: only
    ``ingest.binding`` decides what it may do."""
    row = _LOBBY_MATCH_ROW.search(content)
    cells = [] if row is None else row[1].split(b",")
    text = cells[2].strip() if len(cells) > 2 else b""
    # ``bytes.isdigit`` knows ASCII digits only; ten of them hold every number the column does.
    number = int(text) if text.isdigit() and len(text) <= 10 else 0
    return number if 0 < number < 2**31 else None
