"""缺失字体替换反查：python font_subst.py --samples <清单目录> --out <输出目录>

WPS 导出的 PDF 里嵌入的是实际排版用的字体：逐字读 PDF 字体名，按 docx 里请求的东亚 / 西文字体统计
「请求名 → WPS 实际字体」映射，同时列出我方 inspect 模型里该字体有没有度量（没有就是前端回退 DOM 实测）。
请求字体按段落取 runs 的 fontFamily / eastAsiaFontFamily（模型字段），与 PDF 行按顺序对应到页。
写 <out>/font-subst.json 与 font-subst.md。
"""

import argparse
import ctypes
import json
from collections import Counter, defaultdict
from pathlib import Path

import pypdfium2 as pdfium
from com_lines import text_hash

FONT_NAME_BUF = 256
BASELINE_TOL_PT = 1.5
CJK_RANGE = (0x3400, 0x9FFF)
OURS_ARROW = " -> "


def pdf_fonts(pdf_path: str) -> Counter:
    """PDF 里每种字体覆盖的字符数（去掉子集前缀 ABCDEF+）。"""
    counts: Counter = Counter()
    pdf = pdfium.PdfDocument(pdf_path)
    buf = ctypes.create_string_buffer(FONT_NAME_BUF)
    flags = ctypes.c_int()
    for i in range(len(pdf)):
        tp = pdf[i].get_textpage()
        for c in range(tp.count_chars()):
            n = pdfium.raw.FPDFText_GetFontInfo(tp.raw, c, buf, FONT_NAME_BUF, ctypes.byref(flags))
            if n:
                name = buf.raw[: n - 1].decode("utf-8", "replace")
                counts[name.split("+", 1)[-1]] += 1
    return counts


def pdf_cjk_chars(pdf_path: str) -> dict[int, list[tuple[float, str]]]:
    """每页 CJK 字符的（基线 y，自页顶起算的 pt；字体名）。"""
    out: dict[int, list[tuple[float, str]]] = defaultdict(list)
    pdf = pdfium.PdfDocument(pdf_path)
    buf = ctypes.create_string_buffer(FONT_NAME_BUF)
    flags, x, y = ctypes.c_int(), ctypes.c_double(), ctypes.c_double()
    for i in range(len(pdf)):
        page = pdf[i]
        height, tp = page.get_height(), page.get_textpage()
        for c in range(tp.count_chars()):
            if not CJK_RANGE[0] <= pdfium.raw.FPDFText_GetUnicode(tp.raw, c) <= CJK_RANGE[1]:
                continue
            n = pdfium.raw.FPDFText_GetFontInfo(tp.raw, c, buf, FONT_NAME_BUF, ctypes.byref(flags))
            if n and pdfium.raw.FPDFText_GetCharOrigin(tp.raw, c, ctypes.byref(x), ctypes.byref(y)):
                out[i + 1].append((height - y.value, buf.raw[: n - 1].decode("utf-8", "replace").split("+", 1)[-1]))
    return out


def model_paragraphs(model: dict) -> list[tuple[str, str]]:
    """（段落哈希，段内 CJK 字符最多的请求字体）；只收单一主字体的段落以便归因。"""
    out = []

    def visit(runs: list) -> None:
        text = "".join(r.get("text", "") for r in runs if isinstance(r, dict))
        fonts: Counter = Counter()
        for r in runs:
            cjk = sum(CJK_RANGE[0] <= ord(ch) <= CJK_RANGE[1] for ch in r.get("text", ""))
            if cjk and r.get("style", {}).get("fontFamily"):
                fonts[r["style"]["fontFamily"]] += cjk
        if len(fonts) == 1:
            out.append((text_hash(text), next(iter(fonts))))

    def walk(node) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("runs"), list):
                visit(node["runs"])
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(model.get("blocks", []))
    return out


def attribute(model: dict, wps: dict, pdf_path: str, table: dict) -> None:
    """按段落哈希对齐 WPS 行基线，把该段 CJK 字的 PDF 字体记到「请求字体」名下。"""
    by_hash = defaultdict(list)
    for p in wps.get("paragraphs", []):
        by_hash[p["hash"]].append(p)
    chars = pdf_cjk_chars(pdf_path)
    for h, font in model_paragraphs(model):
        if len(by_hash.get(h, [])) != 1:
            continue
        for line in by_hash[h][0]["lines"]:
            if line.get("baseline") is None:
                continue
            for y, name in chars.get(line["page"], []):
                if abs(y - line["baseline"]) <= BASELINE_TOL_PT:
                    table[font][name] += 1


def ours_table(path: Path) -> dict[str, Counter]:
    table: dict[str, Counter] = defaultdict(Counter)
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    for items in data.values():
        for it in items if isinstance(items, list) else []:
            req, _, got = it["key"].partition(OURS_ARROW)
            table[req.strip('"')][got] += it["glyphs"]
    return table


def requested_fonts(model: dict) -> Counter:
    counts: Counter = Counter()

    def walk(node):
        if isinstance(node, dict):
            style = node.get("style")
            if isinstance(style, dict) and isinstance(node.get("text"), str):
                for key in ("fontFamily", "latinFontFamily"):
                    if isinstance(style.get(key), str):
                        counts[style[key]] += len(node["text"]) or 1
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(model.get("blocks", []))
    if model.get("page", {}).get("defaultFontFamily"):
        counts[model["page"]["defaultFontFamily"]] += 1
    return counts


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    per_doc, missing_docs = {}, defaultdict(list)
    wps_map: dict[str, Counter] = defaultdict(Counter)
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        pdf, model_path = out / "wps" / f"{s['name']}.pdf", out / "model" / f"{s['name']}.json"
        if not pdf.exists() or not model_path.exists():
            continue
        model = json.loads(model_path.read_text(encoding="utf-8"))
        have = set((model.get("fontMetrics") or {}).keys())
        req = requested_fonts(model)
        missing = sorted(f for f in req if f not in have)
        per_doc[s["name"]] = {"source": s.get("source"), "requested": dict(req.most_common()), "noMetrics": missing,
                              "wpsPdfFonts": dict(pdf_fonts(str(pdf)).most_common())}
        for f in missing:
            missing_docs[f].append(s["name"])
        wps_json = out / "wps" / f"{s['name']}.json"
        if wps_json.exists():
            attribute(model, json.loads(wps_json.read_text(encoding="utf-8")), str(pdf), wps_map)
    ours_map = ours_table(out / "fonts-ours.json")
    mapping = {f: {"wps": dict(c.most_common(3)), "ours": dict(ours_map.get(f, Counter()).most_common(3)),
                   "docs": len(missing_docs.get(f, []))} for f, c in wps_map.items()}
    per_doc["_mapping"] = mapping
    (out / "font-subst.json").write_text(json.dumps(per_doc, ensure_ascii=False, indent=1), encoding="utf-8")
    lines = ["# 缺失字体（我方无度量）出现情况与 WPS PDF 实际字体", "", "| 请求字体 | 文档数 | 文档 |", "|---|---|---|"]
    for f, docs in sorted(missing_docs.items(), key=lambda kv: -len(kv[1])):
        lines.append(f"| {f} | {len(docs)} | {', '.join(docs[:8])}{' …' if len(docs) > 8 else ''} |")
    lines += ["", "## 请求字体 → WPS 实际（PDF 嵌入，按段落 CJK 字计数）/ 我方实际（CSS.getPlatformFontsForNode）", "",
              "| 请求字体 | 无度量文档数 | WPS 实际 | 我方实际 |", "|---|---|---|---|"]
    def fmt(d):
        return "，".join(f"{k} {v}" for k, v in d.items()) or "—"

    for f, m in sorted(mapping.items(), key=lambda kv: -sum(kv[1]["wps"].values())):
        lines.append(f"| {f} | {m['docs']} | {fmt(m['wps'])} | {fmt(m['ours'])} |")
    (out / "font-subst.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
