"""Off-peak time bands of a per-token price.

``pricing.time_bands`` is ``{timezone, bands: [{band_id, display_name,
windows: [{start, end, weekdays?}], multiplier? | price_per_million_*?}]}``.
A window is half-open ``[start, end)`` in local ``HH:MM``; ``end <= start``
crosses midnight (``00:30``-``08:30`` stays on one day, ``22:00``-``06:00``
runs into the next one). ``weekdays`` are ISO numbers, 1 = Monday .. 7 =
Sunday, and name the day a window *starts* on; absent means every day.

Shared by the validator (no two bands may cover the same moment) and the
Lite text billing (which band covers the request start); nothing here knows
a vendor.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

TIME_BANDS_KEY = "time_bands"
TIME_BANDS_FIELDS = frozenset({"timezone", "bands"})
TIME_BAND_FIELDS = frozenset({"band_id", "display_name", "windows", "multiplier"})
TIME_WINDOW_FIELDS = frozenset({"start", "end", "weekdays"})
TIME_BAND_MULTIPLIER_KEY = "multiplier"
TIME_BAND_MULTIPLIER_MAX = Decimal("10")
ALL_WEEKDAYS: frozenset[int] = frozenset(range(1, 8))

_MINUTES_PER_DAY = 24 * 60
_MINUTES_PER_WEEK = 7 * _MINUTES_PER_DAY
_HHMM_RE = re.compile(r"^([01][0-9]|2[0-3]):([0-5][0-9])$")


def parse_hhmm(value: object) -> int | None:
    """``"HH:MM"`` (00:00 .. 23:59) as minutes after midnight, else ``None``."""
    if not isinstance(value, str):
        return None
    match = _HHMM_RE.match(value)
    if match is None:
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


def valid_zone(name: object) -> bool:
    if not isinstance(name, str) or not name.strip():
        return False
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


@dataclass(frozen=True, slots=True)
class TimeWindow:
    """One validated window; ``start`` / ``end`` are minutes after local midnight."""

    start: int
    end: int
    weekdays: frozenset[int] = ALL_WEEKDAYS

    @property
    def crosses_midnight(self) -> bool:
        return self.end <= self.start

    def week_spans(self) -> list[tuple[int, int]]:
        """Half-open minute spans in one week (Monday 00:00 = 0), wrapping Sunday -> Monday."""
        spans: list[tuple[int, int]] = []
        for day in sorted(self.weekdays):
            base = (day - 1) * _MINUTES_PER_DAY
            start = base + self.start
            end = base + self.end + (_MINUTES_PER_DAY if self.crosses_midnight else 0)
            if end <= _MINUTES_PER_WEEK:
                spans.append((start, end))
            else:
                spans.append((start, _MINUTES_PER_WEEK))
                spans.append((0, end - _MINUTES_PER_WEEK))
        return spans

    def contains(self, local: datetime) -> bool:
        """``local`` (already in the bands' zone) falls in ``[start, end)``."""
        day = local.isoweekday()
        minute = local.hour * 60 + local.minute
        if not self.crosses_midnight:
            return day in self.weekdays and self.start <= minute < self.end
        previous = 7 if day == 1 else day - 1
        if day in self.weekdays and minute >= self.start:
            return True
        return previous in self.weekdays and minute < self.end


def spans_overlap(first: list[tuple[int, int]], second: list[tuple[int, int]]) -> bool:
    return any(a < d and c < b for a, b in first for c, d in second)


def window_of(raw: Mapping[str, Any]) -> TimeWindow | None:
    """A window from validated config data (``None`` if it does not parse)."""
    start = parse_hhmm(raw.get("start"))
    end = parse_hhmm(raw.get("end"))
    if start is None or end is None or start == end:
        return None
    days = raw.get("weekdays")
    weekdays = frozenset(int(day) for day in days) if days else ALL_WEEKDAYS
    return TimeWindow(start=start, end=end, weekdays=weekdays)


def active_time_band(time_bands: Mapping[str, Any], at: datetime) -> Mapping[str, Any] | None:
    """The band whose window covers ``at`` (an aware instant) in the bands' zone."""
    zone_name = time_bands.get("timezone")
    if not valid_zone(zone_name):
        return None
    local = at.astimezone(ZoneInfo(str(zone_name)))
    for band in time_bands.get("bands") or ():
        if not isinstance(band, Mapping):
            continue
        for raw in band.get("windows") or ():
            window = window_of(raw) if isinstance(raw, Mapping) else None
            if window is not None and window.contains(local):
                return band
    return None


__all__ = [
    "ALL_WEEKDAYS",
    "TIME_BANDS_FIELDS",
    "TIME_BANDS_KEY",
    "TIME_BAND_FIELDS",
    "TIME_BAND_MULTIPLIER_KEY",
    "TIME_BAND_MULTIPLIER_MAX",
    "TIME_WINDOW_FIELDS",
    "TimeWindow",
    "active_time_band",
    "parse_hhmm",
    "spans_overlap",
    "valid_zone",
    "window_of",
]
