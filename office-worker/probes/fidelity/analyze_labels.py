"""特性矩阵样例逐段分析：python analyze_labels.py --samples <清单目录> --out <输出目录> [--only k_single_nogrid]

对清单里带 labels 的样例，逐段输出：WPS 段内行距（COM 行顶差的中位数）、WPS 基线在行内的位置（基线 - 行顶）、
我方段内行距（基线差）、差值、首行基线差，以及按字体度量算出的候选值：
  win = 字号 × (winAscent+winDescent)/em；hhea = 字号 × (hheaAscent-hheaDescent+lineGap)/em；win×1.3。
写 <out>/analysis/<name>.md 与 .json。
"""

import argparse
import itertools
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from compare_doc import align

EAST_ASIAN_FACTOR_CANDIDATE = 1.3


def pitch(lines: list[dict], key: str) -> float | None:
    ys = [(ln["page"], ln.get(key)) for ln in lines if ln.get(key) is not None]
    diffs = [b[1] - a[1] for a, b in itertools.pairwise(ys) if a[0] == b[0]]
    return round(statistics.median(diffs), 2) if diffs else None


def candidates(metrics: dict, font: str, sz_half: int) -> dict:
    m = metrics.get(font)
    if not m:
        return {}
    size = sz_half / 2
    win = size * (m["winAscent"] + m["winDescent"]) / m["unitsPerEm"]
    hhea = size * (m["hheaAscent"] - m["hheaDescent"] + m["lineGap"]) / m["unitsPerEm"]
    return {"win": round(win, 2), "win13": round(win * EAST_ASIAN_FACTOR_CANDIDATE, 2), "hhea": round(hhea, 2)}


def analyze(sample: dict, out: Path) -> list[dict]:
    wps = json.loads((out / "wps" / f"{sample['name']}.json").read_text(encoding="utf-8"))
    ours = json.loads((out / "ours" / f"{sample['name']}.json").read_text(encoding="utf-8"))
    model = json.loads((out / "model" / f"{sample['name']}.json").read_text(encoding="utf-8"))
    metrics = model.get("fontMetrics") or {}
    pairs = {id(w): o for w, o in align(wps["paragraphs"], ours["paragraphs"])}
    rows = []
    for i, label in enumerate(sample["labels"] or []):
        if i >= len(wps["paragraphs"]):
            break
        w = wps["paragraphs"][i]
        o = pairs.get(id(w))
        wl, ol = w["lines"], (o["lines"] if o else [])
        row = {"i": i, **label, "wLines": len(wl), "oLines": len(ol),
               "wPitch": pitch(wl, "y"), "oPitch": pitch(ol, "baseline"),
               "wAscentInLine": round(wl[0]["baseline"] - wl[0]["y"], 2) if wl and wl[0].get("baseline") else None,
               "firstBaselineDelta": round(ol[0]["baseline"] - wl[0]["baseline"], 2) if ol and wl and wl[0].get("baseline") else None,
               "breaksEqual": [ln["normOffset"] for ln in wl] == [ln["normOffset"] for ln in ol]}
        if row["wPitch"] is not None and row["oPitch"] is not None:
            row["pitchDelta"] = round(row["oPitch"] - row["wPitch"], 2)
        # B1 的 r / u 样例标签只记字号与单一字体，没有 latin / eastAsia 两个槽位。
        if "sz" in label and "latin" in label and "eastAsia" in label:
            row["cand_latin"] = candidates(metrics, label["latin"], label["sz"])
            row["cand_ea"] = candidates(metrics, label["eastAsia"], label["sz"])
        rows.append(row)
    return rows


def to_md(name: str, rows: list[dict]) -> str:
    keys = list(rows[0]) if rows else []
    head = "| " + " | ".join(keys) + " |\n|" + "---|" * len(keys)
    body = ["| " + " | ".join(str(r.get(k, "")) for k in keys) + " |" for r in rows]
    return f"# {name}\n\n{head}\n" + "\n".join(body) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    out = Path(args.out)
    only = {s for s in args.only.split(",") if s}
    (out / "analysis").mkdir(exist_ok=True)
    for sample in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        if not sample.get("labels") or (only and sample["name"] not in only):
            continue
        try:
            rows = analyze(sample, out)
        except FileNotFoundError as exc:
            print(f"{sample['name']}: missing {exc.filename}")
            continue
        (out / "analysis" / f"{sample['name']}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
        (out / "analysis" / f"{sample['name']}.md").write_text(to_md(sample["name"], rows), encoding="utf-8")
        print(f"{sample['name']}: {len(rows)} rows")


if __name__ == "__main__":
    main()
