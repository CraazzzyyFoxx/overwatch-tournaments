"""One read-only season pipeline for the scheduled snapshot and the private viewer."""

import asyncio
from collections.abc import AsyncIterator

from ..domain.recap import build_recap


async def build_export(records: AsyncIterator[list]) -> dict:
    """Read one year's records (``recap.sql``) and build its stories; refuses a partial export."""
    header = await anext(records, None)
    if not header or header[0] != "year":
        raise ValueError("Missing year header")
    names: dict[int, str] = {}
    rows: list[list] = []
    async for record in records:
        if record == ["end"]:
            if await anext(records, None) is not None:
                raise ValueError("Unexpected rows after end of year")
            # Seconds of CPU on a full year: keep the event loop serving.
            return await asyncio.to_thread(build_recap, header[1], header[2], names, rows)
        if record[0] == "workspace":
            names[record[1]] = record[2]
        else:
            rows.append(record)
    raise ValueError("Year export incomplete; refusing to publish partial statistics")
