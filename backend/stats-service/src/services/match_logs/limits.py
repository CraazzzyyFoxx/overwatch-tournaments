"""Upload-time checks on a match log's bytes: one message, every enforcement path."""

import csv

MATCH_NOT_FINISHED_MESSAGE = "Match is not finished yet: the log has no match_end event"


def max_base64_length(max_bytes: int) -> int:
    """The longest base64 text that can decode to ``max_bytes``: checked before decoding, so an oversized payload is
    refused without materializing its bytes."""
    return (max_bytes // 3 + 1) * 4


def match_log_oversize_message(nbytes: int, max_bytes: int, *, filename: str | None = None) -> str | None:
    if nbytes <= max_bytes:
        return None
    who = f"Log file {filename}" if filename else "Log file"
    return f"{who} exceeds the maximum size of {max_bytes} bytes"


def match_log_row_types(content: bytes) -> set[str]:
    """The row types a Workshop log carries.

    One without ``match_end`` is unfinished. The decoder fails it anyway; checking at upload turns a log that is still
    being written into an immediate per-file error instead of a stored object and a doomed parse job. The browser
    auto-uploader relies on that answer to keep waiting.
    """
    lines = content.decode("utf-8", errors="replace").splitlines()
    return {row[1].strip() for row in csv.reader(lines) if len(row) > 2}
