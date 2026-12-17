"""特性普查：python feature_census.py --samples <清单目录> --out <输出目录>

逐份扫 docx 的 XML（document / styles / settings / header / footer），统计每个版式特性出现在哪些文档，
再与 summary.json 的对比结果关联：涉及文档数、其中页数不一致的份数、页数差绝对值合计、断点一致率中位。
只统计非自造语料（真实 + 公开测试集），真实文档（web-real / local / user）单列。写 <out>/feature-census.md / .json。
"""

import argparse
import json
import re
import statistics
import zipfile
from pathlib import Path

REAL_SOURCES = {"web-real", "local", "user"}
SYNTHETIC = "synthetic"
CJK_LATIN_ADJ = re.compile(r"[\u4e00-\u9fff][A-Za-z0-9]|[A-Za-z0-9][\u4e00-\u9fff]")
# 特性 → （所在部件, 正则）；部件 doc=document.xml, sty=styles.xml, set=settings.xml, hf=页眉页脚, txt=正文纯文本
FEATURES = {
    "内嵌图片 wp:inline": ("doc", r"<wp:inline\b"),
    "浮动对象 wp:anchor": ("doc", r"<wp:anchor\b"),
    "mc:AlternateContent": ("doc", r"<mc:AlternateContent\b"),
    "文本框 txbxContent": ("doc", r"<w:txbxContent\b"),
    "连续分节 continuous": ("doc", r'<w:type w:val="continuous"'),
    "多节（sectPr≥2）": ("doc", r"(?s)<w:sectPr\b.*<w:sectPr\b"),
    "行网格 docGrid lines/linesAndChars": ("doc", r'<w:docGrid [^>]*w:type="lines(AndChars)?"'),
    "固定行距 exact": ("doc|sty", r'w:lineRule="exact"'),
    "最小行距 atLeast": ("doc|sty", r'w:lineRule="atLeast"'),
    "字符缩进 leftChars/rightChars": ("doc|sty", r'w:(left|right)Chars="[1-9]'),
    "字符缩进 firstLineChars": ("doc|sty", r'w:firstLineChars="[1-9]'),
    "字符缩进 hangingChars": ("doc|sty", r'w:hangingChars="[1-9]'),
    "leftChars+hangingChars 同一 ind": ("doc|sty", (r'<w:ind [^>]*w:leftChars="[1-9][^>]*w:hangingChars="[1-9]'
                                                  r'|<w:ind [^>]*w:hangingChars="[1-9][^>]*w:leftChars="[1-9]')),
    "两端对齐 both": ("doc|sty", r'<w:jc w:val="both"'),
    "分散对齐 distribute": ("doc|sty", r'<w:jc w:val="distribute"'),
    "标点压缩 compressPunctuation": ("set", r"compressPunctuation"),
    "中西文相邻（autoSpace 生效处）": ("txt", None),
    "关闭 autoSpaceDE/DN": ("doc|sty", r'<w:autoSpaceD[EN] w:val="(0|false)"'),
    "连续空格（≥2）": ("doc", r"<w:t[^>]*>[^<]*(  |\u3000\u3000)"),
    "下划线空格填空": ("doc", r"<w:u w:val=\"(?!none)[^\"]+\"/>(?:(?!</w:r>).)*<w:t[^>]*>[ \u3000]+</w:t>"),
    "表格": ("doc", r"<w:tbl>"),
    "表格 vMerge": ("doc", r"<w:vMerge\b"),
    "表格 vAlign": ("doc", r"<w:vAlign w:val=\"(center|bottom)\""),
    "表格 trHeight": ("doc", r"<w:trHeight\b"),
    "表格 tblInd": ("doc|sty", r"<w:tblInd w:w=\"-?[1-9]"),
    "表格 cantSplit": ("doc", r"<w:cantSplit\b"),
    "表格显式 tblCellMar/tcMar": ("doc", r"<w:(tblCellMar|tcMar)>"),
    "浮动表格 tblpPr": ("doc", r"<w:tblpPr\b"),
    "标题行重复 tblHeader": ("doc", r"<w:tblHeader(/>| w:val=\"(1|true|on)\")"),
    "嵌套表格": ("doc", r"<w:tc>(?:(?!</w:tc>).)*<w:tbl>"),
    "图文框 framePr": ("doc", r"<w:framePr\b"),
    "VML 图片 v:imagedata": ("doc", r"<v:imagedata\b"),
    "分栏 cols num≥2": ("doc", r"<w:cols [^>]*w:num=\"([2-9]|\d\d)\""),
    "hint=eastAsia": ("doc|sty", r'w:hint="eastAsia"'),
    "页眉页脚 reference": ("doc", r"<w:(header|footer)Reference\b"),
    "页码域 PAGE": ("hf", r"PAGE"),
    "段落边框 pBdr（正文）": ("doc", r"<w:pBdr>"),
    "页眉页脚里的 pBdr / 边线": ("hf", r"<w:pBdr>"),
    "编号 numPr": ("doc|sty", r"<w:numPr>"),
    "主题字体 *Theme": ("doc|sty", r'w:(eastAsia|ascii|hAnsi)Theme="'),
    "斜体 w:i": ("doc|sty", r"<w:i/>|<w:i w:val=\"(1|true|on)\""),
    "字符间距 rPr spacing": ("doc|sty", r"<w:rPr>(?:(?!</w:rPr>).)*<w:spacing w:val=\"-?[1-9]"),
    "字符缩放 w:w": ("doc|sty", r"<w:w w:val=\"(?!100\")\d+"),
    "文字颜色（非黑/auto）": ("doc|sty", r"<w:color w:val=\"(?!000000|auto)[0-9A-Fa-f]{6}\""),
    "双行合一 combine": ("doc", r"w:combine=\"(1|true|on)\""),
    "黑体 + 加粗": ("doc", r"(?s)<w:rFonts [^>]*黑体[^>]*/>(?:(?!</w:rPr>).)*<w:b/>"),
}


def parts(path: str) -> dict[str, str]:
    out = {"doc": "", "sty": "", "set": "", "hf": ""}
    with zipfile.ZipFile(path) as z:
        for n in z.namelist():
            key = {"word/document.xml": "doc", "word/styles.xml": "sty", "word/settings.xml": "set"}.get(n)
            if key is None and re.match(r"word/(header|footer)\d*\.xml$", n):
                key = "hf"
            if key:
                out[key] += z.read(n).decode("utf-8", "replace")
    out["txt"] = "".join(re.findall(r"<w:t(?: [^>]*)?>([^<]*)</w:t>", out["doc"]))
    return out


def has(feature: str, p: dict[str, str]) -> bool:
    where, rx = FEATURES[feature]
    if rx is None:
        return bool(CJK_LATIN_ADJ.search(p["txt"]))
    return any(re.search(rx, p[w], re.DOTALL) for w in where.split("|"))


def summarize(names: list[str], results: dict, heavy: set[str]) -> dict:
    """heavy 只比前 5 页，页数不计入。"""
    rs = [results[n] for n in names if n in results and n not in heavy]
    return {"docs": len(names), "compared": len(rs),
            "pagesDiff": sum(not r["pagesEqual"] for r in rs),
            "pageAbsDelta": sum(abs(r["pagesWps"] - r["pagesOurs"]) for r in rs),
            "breakMedian": round(statistics.median(r["breakAgree"] for r in rs), 3) if rs else None}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    results = json.loads((out / "summary.json").read_text(encoding="utf-8"))
    manifest = [s for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8"))
                if s.get("source") != SYNTHETIC]
    hits: dict[str, dict[str, list[str]]] = {f: {"real": [], "public": []} for f in FEATURES}
    for s in manifest:
        try:
            p = parts(s["file"])
        except (OSError, zipfile.BadZipFile, KeyError):
            continue
        group = "real" if s.get("source") in REAL_SOURCES else "public"
        for f in FEATURES:
            if has(f, p):
                hits[f][group].append(s["name"])
    n_real = sum(s.get("source") in REAL_SOURCES for s in manifest)
    heavy = {s["name"] for s in manifest if s.get("heavy")}
    by_source = " + ".join(f"{src} {sum(s.get('source') == src for s in manifest)}" for src in sorted(REAL_SOURCES))
    report = {f: {g: summarize(v, results, heavy) | {"names": v} for g, v in groups.items()}
              for f, groups in hits.items()}
    md = ["# 特性普查（非自造语料；页数差为对照台 harness 页数对 WPS）", "",
          f"真实文档 {n_real} 份（{by_source}，heavy 只比前 5 页）；公开测试集 {len(manifest) - n_real} 份。", "",
          "| 特性 | 真实文档数 | 可比份数（不含 heavy） | 其中页数不一致 | 页数差合计 | 断点一致中位 | 公开集文档数 |",
          "|---|---|---|---|---|---|---|"]
    order = sorted(report.items(), key=lambda kv: (-kv[1]["real"]["docs"], kv[0]))
    for f, g in order:
        r = g["real"]
        md.append(f"| {f} | {r['docs']} | {r['compared']} | {r['pagesDiff']} | {r['pageAbsDelta']} | {r['breakMedian']} "
                  f"| {g['public']['docs']} |")
    (out / "feature-census.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "feature-census.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
