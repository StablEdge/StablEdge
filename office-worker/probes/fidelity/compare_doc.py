"""单份文档对比：WPS 基准 JSON 与我方测量 JSON → 页数、断点、基线偏差、页内漂移、行距与段距差。

段落按文本哈希序列对齐（difflib）；同一替换块内段数相等的按位置配对（修订文本口径差异）。
行按段内序号配对：第 k 行对第 k 行。基线偏差 d = 我方 - WPS（磅，正值表示我方偏下），只统计同页的行。
"""

import difflib
import itertools
import statistics

PITCH_TOLERANCE_PT = 0.05


def align(wps: list[dict], ours: list[dict]) -> list[tuple[dict, dict]]:
    sm = difflib.SequenceMatcher(a=[p["hash"] for p in wps], b=[p["hash"] for p in ours], autojunk=False)
    pairs = []
    for tag, a0, a1, b0, b1 in sm.get_opcodes():
        if tag == "equal" or (tag == "replace" and a1 - a0 == b1 - b0):
            pairs.extend(zip(wps[a0:a1], ours[b0:b1], strict=False))
    return pairs


def _break_stats(pairs):
    total = agree = 0
    first = None
    for pi, (w, o) in enumerate(pairs):
        wl, ol = w["lines"], o["lines"]
        n = max(len(wl), len(ol))
        total += n
        for k in range(n):
            a = wl[k] if k < len(wl) else None
            b = ol[k] if k < len(ol) else None
            same = a is not None and b is not None and a["normOffset"] == b["normOffset"] and a["page"] == b["page"]
            agree += same
            if not same and first is None:
                first = {
                    "para": w.get("index", pi),
                    "line": k,
                    "wps": a and [a["page"], a["normOffset"]],
                    "ours": b and [b["page"], b["normOffset"]],
                    "deltaChars": (b["normOffset"] - a["normOffset"]) if a and b else None,
                }
    return total, agree, first


def _line_pairs(pairs):
    """同页且两边都有基线的行对：(页, WPS 基线, 我方基线, 段序号, 行序号)。"""
    out = []
    for pi, (w, o) in enumerate(pairs):
        for k, (a, b) in enumerate(zip(w["lines"], o["lines"], strict=False)):
            if a["page"] == b["page"] and a.get("baseline") is not None and b.get("baseline") is not None:
                out.append((a["page"], a["baseline"], b["baseline"], pi, k))
    return out


def _pitches(lines):
    """相邻行基线差（WPS, 我方, 是否跨段）。只取同页且配对连续的行。"""
    out = []
    for prev, cur in itertools.pairwise(lines):
        if prev[0] != cur[0]:
            continue
        out.append((cur[1] - prev[1], cur[2] - prev[2], cur[3] != prev[3]))
    return out


def _page_drift(lines) -> dict[int, float]:
    by_page: dict[int, list[float]] = {}
    for page, wb, ob, _, _ in lines:
        by_page.setdefault(page, []).append(ob - wb)
    return {page: round(ds[-1] - ds[0], 2) for page, ds in by_page.items()}


def _summ(values: list[float]) -> dict:
    if not values:
        return {"n": 0}
    absv = [abs(v) for v in values]
    return {
        "n": len(values),
        "maxAbs": round(max(absv), 2),
        "meanAbs": round(statistics.fmean(absv), 2),
        "median": round(statistics.median(values), 2),
        "within05": round(sum(v <= 0.5 for v in absv) / len(values), 3),
    }


def compare(wps: dict, ours: dict) -> dict:
    pairs = align(wps["paragraphs"], ours["paragraphs"])
    total, agree, first = _break_stats(pairs)
    lines = _line_pairs(pairs)
    drift = _page_drift(lines)
    pitches = _pitches(lines)
    intra = [o - w for w, o, cross in pitches if not cross]
    cross = [o - w for w, o, c in pitches if c]
    wps_lines = sum(len(p["lines"]) for p in wps["paragraphs"])
    ours_lines = sum(len(p["lines"]) for p in ours["paragraphs"])
    return {
        "pagesWps": wps["pageCount"],
        "pagesOurs": ours["pageCount"],
        "pagesEqual": wps["pageCount"] == ours["pageCount"],
        "parasWps": len(wps["paragraphs"]),
        "parasOurs": len(ours["paragraphs"]),
        "parasAligned": len(pairs),
        "linesWps": wps_lines,
        "linesOurs": ours_lines,
        "breakAgree": round(agree / total, 3) if total else 1.0,
        "firstBreakMismatch": first,
        "baselineDelta": _summ([o - w for _, w, o, _, _ in lines]),
        "pageDrift": drift,
        "maxPageDrift": max((abs(v) for v in drift.values()), default=0.0),
        "intraPitchDelta": _summ(intra),
        "paraGapDelta": _summ(cross),
        "pitchExact": round(sum(abs(v) <= PITCH_TOLERANCE_PT for v in intra) / len(intra), 3) if intra else None,
        "firstLineDelta": round(lines[0][2] - lines[0][1], 2) if lines else None,
    }
