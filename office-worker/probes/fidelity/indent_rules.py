"""字符单位缩进规则验证（全语料）：python indent_rules.py --samples <清单目录> --out <输出目录>

逐段（模型段落按文字哈希与 WPS 一一对齐；跳过表格内、编号段、居中/右对齐段）取 WPS 首行与续行的行首 x，
减去本段所在节的左页边距（多节文档各节页边距可以不同），与几种候选规则比。
「默认字号」是 docDefaults + Normal 合并后的字号（模型 page.defaultSizeHalfPt）。
最后一列是自造样例 v1–v6 实测得到的规则（见 indent_samples.py 与 indent-rules.md 说明），渲染端按它实现。
命中容差 0.3pt。写 <out>/indent-rules-corpus.md / .json（--name 可改）。
"""

import argparse
import json
import re
from collections import Counter
from pathlib import Path

from com_lines import text_hash

# 0.3pt：小于默认字号与本段字号换算差（例 0.57 字 ×(16−11)pt≈2.9pt），又大于 WPS 坐标抖动（≤0.06pt）
TOL_PT = 0.3
CHARS_UNIT = 100
TWIPS_PER_PT = 20
HALF_PT = 2
CHAR_SPACE_UNIT = 4096
# 文档未声明默认字号时 Word/WPS 的缺省值（五号 10.5pt）
FALLBACK_SIZE_HALF_PT = 21
LEFT_ALIGNS = {None, "left", "both", "justify", "start"}
CHAR_GRIDS = {"linesAndChars", "snapToChars"}
# 规则名 → (左/右缩进字号, 首行/悬挂字号, 悬挂时 leftChars 是否指首行位置)
RULES = {
    "左右按默认字号·首行悬挂按本段·leftChars=续行": ("def", "para", False),
    "左右按默认字号·首行悬挂按本段·leftChars=首行": ("def", "para", True),
    "全部按本段字号（改前现状）": ("para", "para", False),
    "全部按默认字号": ("def", "def", False),
}
MEASURED = "WPS 实测规则（阶段 2A）"
# 实测规则里「本段字号」的三种取法（自造样例每段只有一种字号，分不出来，用全语料混排段落比）。
PARA_PICKS = {"·本段=字数最多": "dominant", "·本段=首个有字 run": "first", "·本段=最大字号（渲染端段落 font-size）": "max"}


def para_size(runs: list[dict], default: float, pick: str = "dominant") -> float:
    sized = [(r["style"]["sizeHalfPt"] / HALF_PT, len(r["text"])) for r in runs
             if r.get("text") and r.get("style", {}).get("sizeHalfPt")]
    if pick == "max":
        # 渲染端 primaryRunStyleOf：全部 run（含空 run）里最大的字号。
        all_sizes = [r["style"]["sizeHalfPt"] / HALF_PT for r in runs if r.get("style", {}).get("sizeHalfPt")]
        return max(all_sizes) if all_sizes else default
    if not sized:
        return default
    if pick == "first":
        return sized[0][0]
    counts = Counter()
    for size, n in sized:
        counts[size] += n
    return counts.most_common(1)[0][0]


def predict(style: dict, sizes: dict[str, float], rule: tuple[str, str, bool]) -> tuple[float, float] | None:
    s_left, s_first, left_is_first = sizes[rule[0]], sizes[rule[1]], rule[2]
    if style.get("leftIndentChars") is not None:
        left = style["leftIndentChars"] / CHARS_UNIT * s_left
    else:
        left = (style.get("leftIndentTwips") or 0) / TWIPS_PER_PT
    if style.get("hangingIndentChars") is not None:
        hang = style["hangingIndentChars"] / CHARS_UNIT * s_first
        if left_is_first and style.get("leftIndentChars") is not None:
            return left, left + hang
        return left - hang, left
    if style.get("hangingIndentTwips"):
        return left - style["hangingIndentTwips"] / TWIPS_PER_PT, left
    if style.get("firstLineIndentChars") is not None:
        return left + style["firstLineIndentChars"] / CHARS_UNIT * s_first, left
    return left + (style.get("firstLineIndentTwips") or 0) / TWIPS_PER_PT, left


def measured_rule(style: dict, normal_pt: float, para_pt: float, grid_extra_pt: float) -> tuple[float, float]:
    """自造样例实测规则 → (首行 x, 续行 x)，相对版心左缘：
    - 字符值为 0 视同未写，回落 twips；
    - 左右缩进 1 字符 = 默认字号（docDefaults+Normal）+ 字符网格增量（charSpace/4096，仅字符网格）；
    - 首行 / 悬挂 1 字符 = 本段字号 + 字符网格增量；
    - 写了 hangingChars：首行在 leftChars 处（没有 leftChars 时为 0，left twips 不计），续行再缩进悬挂量；
    - 只写 hanging twips：Word 定义（首行 = 左 − 悬挂）。"""
    def chars(key):
        v = style.get(key)
        return v if v else None

    left_chars = chars("leftIndentChars")
    left_unit, first_unit = normal_pt + grid_extra_pt, para_pt + grid_extra_pt
    left = left_chars / CHARS_UNIT * left_unit if left_chars else (style.get("leftIndentTwips") or 0) / TWIPS_PER_PT
    hang_chars = chars("hangingIndentChars")
    if hang_chars:
        base = left_chars / CHARS_UNIT * left_unit if left_chars else 0.0
        return base, base + hang_chars / CHARS_UNIT * first_unit
    if style.get("hangingIndentTwips"):
        return left - style["hangingIndentTwips"] / TWIPS_PER_PT, left
    first_chars = chars("firstLineIndentChars")
    if first_chars:
        return left + first_chars / CHARS_UNIT * first_unit, left
    return left + (style.get("firstLineIndentTwips") or 0) / TWIPS_PER_PT, left


def grid_extra(page: dict) -> float:
    if page.get("docGridType") not in CHAR_GRIDS:
        return 0.0
    return (page.get("docGridCharSpace") or 0) / CHAR_SPACE_UNIT


def section_pages(model: dict) -> list[dict]:
    """每个顶层块所在节的页面设置：多节文档各节页边距 / 网格可以不同，不能都按首节算。"""
    sections = model.get("sections") or [{"page": model.get("page") or {}, "blockCount": len(model.get("blocks", []))}]
    out = []
    for s in sections:
        out += [s.get("page") or {}] * s["blockCount"]
    return out or [model.get("page") or {}]


def blocks(model: dict):
    pages = section_pages(model)
    for i, b in enumerate(model.get("blocks", [])):
        if b.get("kind") == "paragraph" and not b.get("numberingText"):
            yield b, pages[min(i, len(pages) - 1)]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--skip-re", default="", help="跳过名字匹配该正则的样例（例：^v\\d 去掉用来定规则的自造样例，得留出集成绩）")
    # 输出名不用 indent-rules：那份是人工整理的结论文档（实测 + 本表 + 留出集），不让 analyze 覆盖。
    ap.add_argument("--name", default="indent-rules-corpus")
    args = ap.parse_args()
    skip = re.compile(args.skip_re) if args.skip_re else None
    out = Path(args.out)
    names = [*RULES, *(MEASURED + k for k in PARA_PICKS)]
    hits, totals, docs = Counter(), Counter(), {k: set() for k in names}
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        paths = [out / d / f"{s['name']}.json" for d in ("model", "wps")]
        if not all(p.exists() for p in paths) or (skip and skip.search(s["name"])):
            continue
        model, wps = (json.loads(p.read_text(encoding="utf-8")) for p in paths)
        wmap = Counter(p["hash"] for p in wps["paragraphs"])
        wby = {p["hash"]: p for p in wps["paragraphs"]}
        for b, page in blocks(model):
            st = b.get("style") or {}
            if not any(st.get(k) is not None for k in ("leftIndentChars", "firstLineIndentChars", "hangingIndentChars")):
                continue
            if st.get("align") not in LEFT_ALIGNS:
                continue
            h = text_hash("".join(r.get("text", "") for r in b.get("runs", [])))
            if wmap.get(h) != 1 or wby[h].get("inTable") or len(wby[h]["lines"]) < 2:
                continue
            lines = wby[h]["lines"]
            if lines[0].get("x") is None or lines[1].get("x") is None:
                continue
            margin = (page.get("margin") or {}).get("leftTwips", 0) / TWIPS_PER_PT
            default = (page.get("defaultSizeHalfPt") or FALLBACK_SIZE_HALF_PT) / HALF_PT
            got = (lines[0]["x"] - margin, lines[1]["x"] - margin)
            sizes = {"def": default, "para": para_size(b.get("runs", []), default)}
            kind = "悬挂" if st.get("hangingIndentChars") is not None else (
                "左右" if st.get("leftIndentChars") is not None else "首行")
            kind += "·本段字号≠默认" if sizes["para"] != default else "·本段字号=默认"
            kind += "·字符网格" if grid_extra(page) else ""
            totals[kind] += 1
            preds = {name: predict(st, sizes, rule) for name, rule in RULES.items()}
            for label, pick in PARA_PICKS.items():
                preds[MEASURED + label] = measured_rule(st, default, para_size(b.get("runs", []), default, pick), grid_extra(page))
            for name, pred in preds.items():
                if pred and all(abs(a - b) <= TOL_PT for a, b in zip(pred, got, strict=True)):
                    hits[(kind, name)] += 1
                    docs[name].add(s["name"])
    md = [f"# 字符单位缩进规则验证（WPS 首行 / 续行 x，容差 {TOL_PT}pt）", "",
          "| 段落类别 | 段数 | " + " | ".join(names) + " |", "|---|---|" + "---|" * len(names)]
    for kind, n in sorted(totals.items()):
        md.append(f"| {kind} | {n} | " + " | ".join(str(hits[(kind, r)]) for r in names) + " |")
    md += ["", "命中段数合计：" + "；".join(f"{r} {sum(hits[(k, r)] for k in totals)}/{sum(totals.values())}" for r in names),
           "", "命中文档数：" + "；".join(f"{r} {len(d)}" for r, d in docs.items())]
    (out / f"{args.name}.json").write_text(json.dumps({"totals": totals, "hits": {f"{k}|{r}": v for (k, r), v in hits.items()}},
                                                     ensure_ascii=False, indent=1), encoding="utf-8")
    (out / f"{args.name}.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
