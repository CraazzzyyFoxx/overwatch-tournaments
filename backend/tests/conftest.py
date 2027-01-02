import sys
from pathlib import Path

# ``uv run pytest tests`` (unlike ``python -m pytest``) leaves the backend root off sys.path; ``scripts`` and ``shared``
# live there.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
