"""缺失字体替换不一致的影响占比：python subst_impact.py --samples <清单目录> --out <输出目录>

依赖 font_subst.py 产出的 <out>/font-subst.json（_mapping：请求字体 → WPS 实际 / 我方实际）。
逐段（按文字哈希一一对齐的段落）判断该段主 CJK 字体两边实际字体是否一致，统计：
断行不一致的段落里有多少是「替换不一致段」，以及两类段落各自的断行不一致率、段内行距差。
写 <out>/subst-impact.md 与 subst-impact.json。
"""

import argparse
import itertools
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from font_subst import model_paragraphs

PITCH_TOL_PT = 0.3
NAME_SEPARATORS = re.compile(r"[-_ ]")
NAME_STYLE_SUFFIX = re.compile(r"(regular|bold|extralight|light|heavy|thin|medium|italic|psmt|mt|ps)+$")


def norm_font(name: str) -> str:
    """PDF PostScript 名与 CSS 平台字体名归一：去分隔符、去字重后缀、小写。"""
    return NAME_STYLE_SUFFIX.sub("", NAME_SEPARATORS.sub("", name.strip()).lower())


def inconsistent_fonts(mapping: dict) -> set[str]:
    """WPS 对该请求字体的主替换字体不在我方实际字体（任一条目的任一组成）里，即为不一致。"""
    bad = set()
    for font, m in mapping.items():
        wps = next(iter(m["wps"]), None)
        ours = {norm_font(part) for key in m["ours"] for part in key.split(",") if part.strip()}
        if wps and ours and norm_font(wps) not in ours:
            bad.add(font)
    return bad


def pitch(lines: list[dict], key: str) -> float | None:
    ys = [(ln["page"], ln.get(key)) for ln in lines if ln.get(key) is not None]
    diffs = [b[1] - a[1] for a, b in itertools.pairwise(ys) if a[0] == b[0] and b[1] > a[1]]
    return statistics.median(diffs) if diffs else None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    subst = json.loads((out / "font-subst.json").read_text(encoding="utf-8"))
    bad = inconsistent_fonts(subst.get("_mapping", {}))
    stats: dict[str, Counter] = defaultdict(Counter)
    pitch_d: dict[str, list[float]] = defaultdict(list)
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        paths = [out / d / f"{s['name']}.json" for d in ("model", "wps", "ours")]
        if not all(p.exists() for p in paths):
            continue
        model, wps, ours = (json.loads(p.read_text(encoding="utf-8")) for p in paths)
        wmap, omap = defaultdict(list), defaultdict(list)
        for p in wps["paragraphs"]:
            wmap[p["hash"]].append(p)
        for p in ours["paragraphs"]:
            omap[p["hash"]].append(p)
        for h, font in model_paragraphs(model):
            if len(wmap.get(h, [])) != 1 or len(omap.get(h, [])) != 1:
                continue
            w, o = wmap[h][0], omap[h][0]
            if len(w["lines"]) < 2 and len(o["lines"]) < 2:
                continue
            cls = "替换不一致" if font in bad else "字体一致"
            same = [ln["normOffset"] for ln in w["lines"]] == [ln["normOffset"] for ln in o["lines"]]
            stats[cls]["paras"] += 1
            stats[cls]["breakMismatch"] += 0 if same else 1
            wp, op = pitch(w["lines"], "baseline"), pitch(o["lines"], "baseline")
            if wp is not None and op is not None:
                pitch_d[cls].append(op - wp)
                stats[cls]["pitchOff"] += abs(op - wp) > PITCH_TOL_PT
                stats[cls]["pitchN"] += 1
    total_mis = sum(c["breakMismatch"] for c in stats.values()) or 1
    md = ["# 字体替换不一致的影响占比", "", f"替换不一致字体（WPS 实际 ≠ 我方实际）：{', '.join(sorted(bad))}", "",
          "| 段落类别 | 多行段数 | 断行不一致段 | 断行不一致率 | 占全部断行不一致段 | 行距差>0.3pt 段 | 行距差中位 |",
          "|---|---|---|---|---|---|---|"]
    for cls, c in stats.items():
        med = statistics.median(pitch_d[cls]) if pitch_d[cls] else None
        md.append(f"| {cls} | {c['paras']} | {c['breakMismatch']} | {c['breakMismatch'] / max(c['paras'], 1):.1%} "
                  f"| {c['breakMismatch'] / total_mis:.1%} | {c['pitchOff']}/{c['pitchN']} | {med if med is None else round(med, 2)} |")
    report = {"inconsistentFonts": sorted(bad), "stats": {k: dict(v) for k, v in stats.items()}}
    (out / "subst-impact.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "subst-impact.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
