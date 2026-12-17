"""按段落特性拆分一致率：python feature_breakdown.py --samples <清单目录> --out <输出目录> [--sources web-real,local,user]

逐段（模型段落按文字哈希与 WPS / 我方一一对齐）取段落属性（行距规则、网格、对齐、字符单位缩进、
是否中西混排），统计每个属性取值下：多行段数、断行不一致率、段内行距差 >0.3pt 的比例与中位差。
写 <out>/feature-breakdown.md / .json，用于按真实文档出现率排定修复优先级。
"""

import argparse
import json
import re
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from com_lines import text_hash
from subst_impact import PITCH_TOL_PT, pitch

DEFAULT_SOURCES = "web-real,local,user"
GRID_TYPES = {"lines", "linesAndChars"}
LATIN_RE = re.compile(r"[A-Za-z0-9]")
CJK_RE = re.compile(r"[\u3400-\u9fff]")
PUNCT_RE = re.compile(r"[，。、；：？！“”‘’（）《》〔〕【】]")
TWIPS_PER_LINE = 240


def features(style: dict, text: str, grid_type: str | None) -> dict[str, str]:
    rule, line = style.get("lineRule"), style.get("lineTwips")
    if rule == "exact":
        rule_v = "exact"
    elif rule == "atLeast":
        rule_v = "atLeast"
    else:
        rule_v = "auto×1" if not line or line == TWIPS_PER_LINE else "auto×m"
    grid_on = grid_type in GRID_TYPES and style.get("snapToGrid") is not False
    return {
        "行距规则": rule_v,
        "行网格生效": "是" if grid_on else "否",
        "对齐": style.get("align") or "left",
        "字符单位缩进": "是" if any(style.get(k) is not None for k in
                              ("leftIndentChars", "firstLineIndentChars", "hangingIndentChars")) else "否",
        "中西混排": "是" if CJK_RE.search(text) and LATIN_RE.search(text) else ("纯西文" if not CJK_RE.search(text) else "纯中文"),
        "含全角标点": "是" if PUNCT_RE.search(text) else "否",
    }


def model_paras(model: dict):
    grid_type = (model.get("page") or {}).get("docGridType")

    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get("runs"), list) and isinstance(node.get("style"), dict):
                text = "".join(r.get("text", "") for r in node["runs"] if isinstance(r, dict))
                yield text_hash(text), features(node["style"], text, grid_type)
            for v in node.values():
                yield from walk(v)
        elif isinstance(node, list):
            for v in node:
                yield from walk(v)

    yield from walk(model.get("blocks", []))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--sources", default=DEFAULT_SOURCES)
    args = ap.parse_args()
    out, sources = Path(args.out), set(args.sources.split(","))
    stats: dict[tuple[str, str], Counter] = defaultdict(Counter)
    deltas: dict[tuple[str, str], list[float]] = defaultdict(list)
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        if s.get("source") not in sources or s.get("heavy"):
            continue
        paths = [out / d / f"{s['name']}.json" for d in ("model", "wps", "ours")]
        if not all(p.exists() for p in paths):
            continue
        model, wps, ours = (json.loads(p.read_text(encoding="utf-8")) for p in paths)
        wmap, omap = Counter(p["hash"] for p in wps["paragraphs"]), Counter(p["hash"] for p in ours["paragraphs"])
        wby = {p["hash"]: p for p in wps["paragraphs"]}
        oby = {p["hash"]: p for p in ours["paragraphs"]}
        for h, feats in model_paras(model):
            if wmap.get(h) != 1 or omap.get(h) != 1:
                continue
            w, o = wby[h], oby[h]
            if max(len(w["lines"]), len(o["lines"])) < 2:
                continue
            same = [ln["normOffset"] for ln in w["lines"]] == [ln["normOffset"] for ln in o["lines"]]
            wp, op = pitch(w["lines"], "baseline"), pitch(o["lines"], "baseline")
            for key in feats.items():
                stats[key]["n"] += 1
                stats[key]["mis"] += 0 if same else 1
                if wp is not None and op is not None:
                    deltas[key].append(op - wp)
                    stats[key]["pOff"] += abs(op - wp) > PITCH_TOL_PT
    md = [f"# 按段落特性拆分（来源：{args.sources}，不含 heavy；只计多行且哈希唯一对齐的段）", "",
          "| 特性 | 取值 | 段数 | 断行不一致率 | 行距差>0.3pt | 行距差中位(我方-WPS) |", "|---|---|---|---|---|---|"]
    for (feat, val), c in sorted(stats.items()):
        d = deltas[(feat, val)]
        md.append(f"| {feat} | {val} | {c['n']} | {c['mis'] / c['n']:.1%} | {c['pOff']}/{len(d)} "
                  f"| {round(statistics.median(d), 2) if d else '—'} |")
    (out / "feature-breakdown.json").write_text(json.dumps({f"{k[0]}={k[1]}": dict(v) for k, v in stats.items()},
                                                          ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "feature-breakdown.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
