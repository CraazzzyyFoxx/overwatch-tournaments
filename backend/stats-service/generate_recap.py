"""Build the private viewer from one read-only PostgreSQL export of the year.

From stats-service (with the psql environment set):
  psql -XqAt -v year=2026 -f src/services/recap.sql | python generate_recap.py --output /tmp/owt-recap
  python -m http.server 8765 --bind 127.0.0.1 --directory /tmp/owt-recap

Optional --art supplies an offline JSON pack: heroes/maps keyed by English name, values are image data URIs.
The output includes all public player histories. Keep the directory out of version control and public web roots.
"""

import argparse
import asyncio
import json
import shutil
import sys
from collections import Counter
from collections.abc import AsyncIterator
from pathlib import Path

from src.domain.recap_awards import RULES
from src.services.recap_export import build_export

ROOT = Path(__file__).resolve().parent


def summarize(data: dict) -> dict:
    players = data["scopes"][0]["players"]
    return {
        "year": data["year"],
        "as_of": data["asOf"],
        "scopes": {s["id"]: s["community"]["players"] for s in data["scopes"]},
        "roles": dict(sorted(Counter(p["role"] for p in players).items())),
        "titles": dict(sorted(Counter(p["title"]["name"] for p in players).items())),
        "awards_per_player": dict(sorted(Counter(str(len(p["awards"])) for p in players).items())),
        "distinct_stories": len(
            {
                (p["title"]["name"], tuple(a["name"] for a in p["awards"]), tuple(f["name"] for f in p["facts"]))
                for p in players
            }
        ),
        "rarities_shown": dict(sorted(Counter(a["rarity"] for p in players for a in p["awards"]).items())),
        "catalog": {"titles": len({r.title for r in RULES if r.title}), "awards": len(RULES)},
    }


async def _records() -> AsyncIterator[list]:
    for line in sys.stdin:
        if line.strip():
            yield json.loads(line)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, required=True, help="Private static output directory")
    parser.add_argument("--art", type=Path, help="Offline game art JSON")
    args = parser.parse_args()
    data = asyncio.run(build_export(_records()))
    output = args.output
    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    for asset in ("index.html", "style.css", "viewer.js"):
        shutil.copyfile(ROOT / "recap_viewer" / asset, output / asset)
    fonts = ROOT.parents[1] / "frontend" / "src" / "app" / "fonts"
    for font in ("onest-variable.woff2", "Onest-OFL.txt"):
        shutil.copyfile(fonts / font, output / font)
    if args.art:
        shutil.copyfile(args.art, output / "art.json")
    elif not (output / "art.json").exists():
        (output / "art.json").write_text("{}", encoding="utf-8")
    temporary = output / "annual.json.tmp"
    with temporary.open("w", encoding="utf-8") as fp:
        json.dump(data, fp, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    temporary.replace(output / "annual.json")
    print(json.dumps(summarize(data), ensure_ascii=False))


if __name__ == "__main__":
    main()
