from __future__ import annotations

import json
from typing import Any


def parse_change_set(raw: str) -> dict[str, Any]:
    parsed: Any = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("change_set_json must decode to an object")
    return parsed
