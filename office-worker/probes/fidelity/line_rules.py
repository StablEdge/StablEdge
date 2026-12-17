"""行高规则拟合：python line_rules.py --out <输出目录> [--names k_single_nogrid,...]

读 analyze_labels 产出的 <out>/analysis/k_*.json（每段一行：字体组合 × 文字 × 字号 × 行距规则 × 网格），
用系统字体文件的真实度量算各候选公式，统计 WPS 段内行距（wPitch）与我方（oPitch）分别命中哪条公式。
候选公式只由字体度量、字号、行距值、网格行距组成，不含针对字体名的常数。
写 <out>/analysis/line-rules.md 与 line-rules.json。
"""

import argparse
import json
import math
import os
import sys
from pathlib import Path

from fontTools.ttLib import TTCollection, TTFont

TOL_PT = 0.12
CJK_CODEPAGE_BITS = (17, 18, 19, 20, 21)  # OS/2 ulCodePageRange1：日/简中/韩/繁中/韩(Johab)
EA_FACTOR = 1.3
GRID_EPS = 0.02
FONT_DIRS = (Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts",
             Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/Windows/Fonts")
RULE_VALUE_PT = {"single": None, "multi15": 1.5, "exact20": 20.0, "exact28": 28.0, "exact12": 12.0,
                 "atleast15": 15.0}


def font_index(wanted: set[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for d in FONT_DIRS:
        for f in d.glob("*.tt[fc]") if d.exists() else []:
            try:
                fonts = TTCollection(str(f), lazy=True).fonts if f.suffix.lower() == ".ttc" else [TTFont(str(f), lazy=True)]
            except Exception as exc:  # noqa: BLE001 - 损坏或非常规字体文件跳过
                print(f"skip font {f.name}: {exc}", file=sys.stderr)
                continue
            for font in fonts:
                names = {n.toUnicode() for n in font["name"].names if n.nameID in (1, 4)}
                hit = [n for n in names if n in wanted and n not in out]
                if not hit:
                    continue
                os2, hhea, em = font["OS/2"], font["hhea"], font["head"].unitsPerEm
                m = {"win": (os2.usWinAscent + os2.usWinDescent) / em,
                     "hhea": (hhea.ascent - hhea.descent + hhea.lineGap) / em,
                     "cjk": any(os2.ulCodePageRange1 >> b & 1 for b in CJK_CODEPAGE_BITS)}
                for n in hit:
                    out[n] = m
    return out


def natural(m: dict | None, sz: float) -> float | None:
    if not m:
        return None
    return sz * m["win"] * EA_FACTOR if m["cjk"] else sz * m["hhea"]


def snap(v: float, p: float) -> float:
    return math.ceil(v / p - GRID_EPS) * p


def candidates(row: dict, fonts: dict, grid_pt: float | None) -> dict[str, float]:
    sz = row["sz"] / 2
    ea, la = natural(fonts.get(row["eastAsia"]), sz), natural(fonts.get(row["latin"]), sz)
    used = {"cn": [ea], "en": [la], "mix": [ea, la]}[row["text"]]
    nat = max(v for v in used if v is not None) if any(v is not None for v in used) else None
    ea_only = ea  # 假设：行高只看东亚字体（我方现状：西文行按东亚字体度量算）
    rule, val = row["rule"], RULE_VALUE_PT.get(row["rule"])
    out: dict[str, float] = {}
    for label, n in (("maxFonts", nat), ("eaFontOnly", ea_only)):
        if n is None:
            continue
        if rule.startswith("exact"):
            out[f"{label}:exact"] = val
        elif rule == "atleast15":
            out[f"{label}:max(L,nat)"] = max(val, n)
            if grid_pt:
                out[f"{label}:snap(max(L,nat))"] = snap(max(val, n), grid_pt)
                out[f"{label}:max(L,snap(nat))"] = max(val, snap(n, grid_pt))
        else:
            mult = val or 1.0
            out[f"{label}:m*nat"] = mult * n
            if grid_pt:
                out[f"{label}:m*snap(nat)"] = mult * snap(n, grid_pt)
                out[f"{label}:snap(m*nat)"] = snap(mult * n, grid_pt)
                out[f"{label}:max(m*pitch,snap(nat))"] = max(mult * grid_pt, snap(n, grid_pt))
    return out


def fit(rows: list[dict], fonts: dict, grid_pt: float | None, key: str) -> dict[str, int]:
    hits: dict[str, int] = {}
    for r in rows:
        if r.get(key) is None:
            continue
        for name, v in candidates(r, fonts, grid_pt).items():
            if abs(v - r[key]) <= TOL_PT:
                hits[name] = hits.get(name, 0) + 1
    return dict(sorted(hits.items(), key=lambda kv: -kv[1]))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--names", default="")
    ap.add_argument("--grid-pt", type=float, default=15.6, help="k_*_lines 样例的 docGrid linePitch（pt）")
    args = ap.parse_args()
    adir = Path(args.out) / "analysis"
    files = [adir / f"{n}.json" for n in args.names.split(",") if n] or sorted(adir.glob("k_*.json"))
    tables = {f.stem: json.loads(f.read_text(encoding="utf-8")) for f in files}
    wanted = {r[k] for rows in tables.values() for r in rows for k in ("latin", "eastAsia")}
    fonts = font_index(wanted)
    report, md = {}, [f"# 行高规则拟合（容差 ±{TOL_PT:.2f}pt）", "", "字体度量：" + "；".join(
        f"{n} win={m['win']:.3f} hhea+gap={m['hhea']:.3f} cjk={m['cjk']}" for n, m in sorted(fonts.items())), ""]
    for name, rows in tables.items():
        grid = args.grid_pt if name.endswith("_lines") else None
        n_w = sum(r.get("wPitch") is not None for r in rows)
        w, o = fit(rows, fonts, grid, "wPitch"), fit(rows, fonts, grid, "oPitch")
        report[name] = {"rows": len(rows), "wpsRows": n_w, "wps": w, "ours": o}
        md += [f"## {name}（有 WPS 行距的段 {n_w}/{len(rows)}）",
               "- WPS 命中：" + "，".join(f"{k} {v}" for k, v in list(w.items())[:4]),
               "- 我方命中：" + "，".join(f"{k} {v}" for k, v in list(o.items())[:4]), ""]
    (adir / "line-rules.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (adir / "line-rules.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    print("\n".join(md))


if __name__ == "__main__":
    main()
