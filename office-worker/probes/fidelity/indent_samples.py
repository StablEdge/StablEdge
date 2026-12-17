"""字符单位缩进实测（自造样例 v*）：python indent_samples.py --samples <清单目录> --out <输出目录> [--md 路径]

逐段（labels 与顶层段落一一对应）取 WPS 首行 / 续行行首 x，减去本段所在节的左页边距，得到实测缩进（pt）；
再反推「1 字符」= 多少 pt（字符值 / 100 除实测量），与候选字号比：
  D = docDefaults 字号、N = Normal 样式字号（未设时 = D）、S = 本段段落样式链字号（无 pStyle 时 = N）、
  P = 本段 run 字号、M = 段落标记字号（未设时 = S）、
  G = 字符网格宽（linesAndChars：D + charSpace/4096）。
悬挂缩进同时检验两种语义：Word 定义（首行 = 左 − 悬挂，续行 = 左）与「首行 = 左，续行 = 左 + 悬挂」。
"""

import argparse
import json
import re
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

from com_lines import text_hash

TOL_PT = 0.3
TWIPS_PER_PT = 20
CHARS_UNIT = 100


def section_margins(model: dict) -> list[float]:
    """每个顶层块所在节的左页边距（pt）。"""
    sections = model.get("sections") or [{"page": model["page"], "blockCount": len(model["blocks"])}]
    out = []
    for s in sections:
        out += [s["page"]["margin"]["leftTwips"] / TWIPS_PER_PT] * s["blockCount"]
    return out


def grid_pitch(docx: str, default_pt: float) -> float | None:
    with zipfile.ZipFile(docx) as z:
        xml = z.read("word/document.xml").decode("utf8")
    grid = re.findall(r"<w:docGrid\b[^>]*>", xml)
    if not grid or 'w:type="linesAndChars"' not in grid[-1]:
        return None
    m = re.search(r'w:charSpace="(-?\d+)"', grid[-1])
    return default_pt + (int(m.group(1)) / 4096 if m else 0)


def candidates(label: dict, grid: float | None) -> dict[str, float]:
    d = label["defaultSz"] / 2
    n = (label.get("normalSz") or label["defaultSz"]) / 2
    s = (label.get("styleSz") or label.get("normalSz") or label["defaultSz"]) / 2
    out = {"D": d, "N": n, "S": s, "P": label["paraSz"] / 2, "M": (label.get("markSz") or s * 2) / 2}
    if grid:
        out["G"] = grid
    return out


def pt(chars, twips, unit: float) -> float:
    return chars / CHARS_UNIT * unit if chars is not None else (twips or 0) / TWIPS_PER_PT


def predict(st: dict, left_unit: float, first_unit: float, hang_left_is_first: bool) -> tuple[float, float]:
    left = pt(st.get("leftIndentChars"), st.get("leftIndentTwips"), left_unit)
    if st.get("hangingIndentChars") is not None or st.get("hangingIndentTwips"):
        hang = pt(st.get("hangingIndentChars"), st.get("hangingIndentTwips"), first_unit)
        return (left, left + hang) if hang_left_is_first else (left - hang, left)
    return left + pt(st.get("firstLineIndentChars"), st.get("firstLineIndentTwips"), first_unit), left


def rows_of(sample: dict, out: Path):
    paths = [out / d / f"{sample['name']}.json" for d in ("model", "wps")]
    if not all(p.exists() for p in paths):
        return
    model, wps = (json.loads(p.read_text(encoding="utf-8")) for p in paths)
    margins = section_margins(model)
    wby = {p["hash"]: p for p in wps["paragraphs"]}
    grid = grid_pitch(sample["file"], (model["page"].get("defaultSizeHalfPt") or 21) / 2)
    blocks = [b for b in model["blocks"] if b.get("kind") == "paragraph"]
    for i, (label, block) in enumerate(zip(sample["labels"], blocks, strict=False)):
        w = wby.get(text_hash("".join(r.get("text", "") for r in block.get("runs", []))))
        if not w or len(w["lines"]) < 2 or w["lines"][0].get("x") is None or w["lines"][1].get("x") is None:
            continue
        margin = margins[i] if i < len(margins) else margins[-1]
        got = (round(w["lines"][0]["x"] - margin, 2), round(w["lines"][1]["x"] - margin, 2))
        yield {"doc": sample["name"], "i": i, **label, "style": block.get("style") or {}, "got": got,
               "cands": candidates(label, grid)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--md")
    args = ap.parse_args()
    out = Path(args.out)
    rows = []
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        if s["name"].startswith("v") and "indent" in s["name"] and s.get("labels"):
            rows += list(rows_of(s, out))
    # 候选规则：左右缩进单位 × 首行/悬挂单位 × 悬挂语义；按缩进写法（case）分别计命中。
    keys = sorted({k for r in rows for k in r["cands"]})
    rules = [(lu, fu, h) for lu in keys for fu in keys for h in (False, True)]
    hits, totals = defaultdict(Counter), Counter()
    for r in rows:
        totals[r["case"]] += 1
        for lu, fu, h in rules:
            if lu not in r["cands"] or fu not in r["cands"]:
                continue
            pred = predict(r["style"], r["cands"][lu], r["cands"][fu], h)
            if all(abs(a - b) <= TOL_PT for a, b in zip(pred, r["got"], strict=True)):
                hits[r["case"]][(lu, fu, h)] += 1
    md = [f"# 字符单位缩进实测（自造样例 v1–v5，WPS 行首 x − 本节左页边距，容差 {TOL_PT}pt）", "",
          "候选单位：D=docDefaults 字号，N=Normal 样式字号，S=本段段落样式链字号，P=本段 run 字号，M=段落标记字号，G=字符网格宽。",
          "规则记作「左右单位/首行悬挂单位/悬挂语义」，悬挂语义 W=Word 定义（首行=左−悬挂），F=首行=左、续行=左+悬挂。", "",
          "| 缩进写法 | 段数 | 全部命中的规则 | 最佳规则（命中数） |", "|---|---|---|---|"]
    for case, n in sorted(totals.items()):
        full = [f"{lu}/{fu}/{'F' if h else 'W'}" for (lu, fu, h), c in hits[case].items() if c == n]
        best = hits[case].most_common(3)
        md.append(f"| {case} | {n} | {'、'.join(sorted(full)) or '无'} | "
                  + "；".join(f"{lu}/{fu}/{'F' if h else 'W'} {c}" for (lu, fu, h), c in best) + " |")
    md += ["", "## 逐段实测（pt）", "", "| 文档 | 段 | 写法 | 字体 | D | N | S | M | P | 首行 x | 续行 x |", "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        c = r["cands"]
        md.append(f"| {r['doc']} | {r['i']} | {r['case']} | {r['font']} | {c['D']} | {c['N']} | {c['S']} | {c['M']} | {c['P']} | {r['got'][0]} | {r['got'][1]} |")
    text = "\n".join(md) + "\n"
    if args.md:
        Path(args.md).write_text(text, encoding="utf-8")
    print("\n".join(md[:8 + len(totals)]))


if __name__ == "__main__":
    main()
