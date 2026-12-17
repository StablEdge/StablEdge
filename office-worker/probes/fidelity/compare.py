"""全语料对比汇总：python compare.py --samples <语料目录> --out <输出目录> [--worst 5]

读 <out>/wps/<name>.json 与 <out>/ours/<name>.json，逐份算 compare_doc.compare，
写 <out>/summary.json 与 <out>/summary.md（总表 + 全语料分布 + 最差几份）。
"""

import argparse
import json
import statistics
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from compare_doc import compare

TARGET_BASELINE_PT = 0.5
TARGET_DRIFT_PT = 1.0
WORD_NOTE = "Word：本机未安装 Microsoft Word（Word.Application 注册指向 WPS），Word 列不采集。"


def load(path: Path) -> dict | None:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def badness(r: dict) -> float:
    """排序用：页数不等最重，其次断点不一致率，再次基线最大偏差。"""
    return (0 if r["pagesEqual"] else 100) + (1 - r["breakAgree"]) * 50 + r["baselineDelta"].get("maxAbs", 0)


def fmt_first(f: dict | None) -> str:
    if not f:
        return "—"
    return f"段{f['para']}行{f['line']} W{f['wps']} O{f['ours']} Δ{f['deltaChars']}"


def row(name: str, src: str, r: dict) -> str:
    b, ip, gap = r["baselineDelta"], r["intraPitchDelta"], r["paraGapDelta"]
    return (
        f"| {name} | {src} | {r['pagesWps']}/{r['pagesOurs']}{'' if r['pagesEqual'] else ' ✗'} "
        f"| {r['linesWps']}/{r['linesOurs']} | {r['breakAgree']:.1%} | {fmt_first(r['firstBreakMismatch'])} "
        f"| {b.get('maxAbs', '—')} | {b.get('meanAbs', '—')} | {r['maxPageDrift']} "
        f"| {ip.get('median', '—')} | {gap.get('median', '—')} | {r['firstLineDelta']} |"
    )


def distribution(results: dict[str, dict]) -> list[str]:
    rs = list(results.values())
    if not rs:
        return ["（无结果）"]
    breaks = [r["breakAgree"] for r in rs]
    maxes = [r["baselineDelta"].get("maxAbs", 0) for r in rs]
    drifts = [r["maxPageDrift"] for r in rs]
    return [
        f"- 份数：{len(rs)}；页数一致：{sum(r['pagesEqual'] for r in rs)}/{len(rs)}",
        (f"- 逐行断点一致率：中位 {statistics.median(breaks):.1%}，最低 {min(breaks):.1%}，"
         f"100% 的 {sum(b == 1 for b in breaks)} 份"),
        (f"- 逐行基线最大偏差（pt）：中位 {statistics.median(maxes):.2f}，最大 {max(maxes):.2f}，"
         f"≤{TARGET_BASELINE_PT} 的 {sum(m <= TARGET_BASELINE_PT for m in maxes)} 份"),
        (f"- 页内累计漂移（pt）：中位 {statistics.median(drifts):.2f}，最大 {max(drifts):.2f}，"
         f"≤{TARGET_DRIFT_PT} 的 {sum(d <= TARGET_DRIFT_PT for d in drifts)} 份"),
    ]


PUBLIC_SOURCES = {"web-libreoffice", "web-poi", "web-python-docx"}
STAGES = ("model", "wps", "ours")


def group_of(s: dict) -> str:
    """汇总分组：真实文档按存出方拆开，heavy 单列（只做前 5 页冒烟），公开测试集合并。"""
    src = s.get("source", "synthetic")
    if s.get("heavy"):
        return "heavy 冒烟（前 5 页）"
    if src == "web-real":
        return f"真实文档·{'WPS' if s.get('savedBy') == 'wps' else 'Word'} 存出"
    if src in PUBLIC_SOURCES:
        return "公开测试集"
    return {"synthetic": "自造样例", "user": "用户样例", "local": "本机真实文档"}.get(src, src)


def failures(out: Path) -> list[str]:
    lines = []
    for stage in STAGES:
        data = load(out / stage / "_failures.json") or {}
        lines += [f"- {stage}：{name} — {str(why)[:120]}" for name, why in data.items()]
    return lines or ["- 无"]


def grouped(manifest: list[dict], results: dict[str, dict]) -> list[str]:
    groups: dict[str, dict[str, dict]] = {}
    for s in manifest:
        if s["name"] in results:
            groups.setdefault(group_of(s), {})[s["name"]] = results[s["name"]]
    lines = []
    for g, rs in groups.items():
        lines += [f"### {g}", *distribution(rs), ""]
    return lines


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--worst", type=int, default=5)
    args = ap.parse_args()
    out = Path(args.out)
    manifest = json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8"))
    results, missing = {}, []
    for s in manifest:
        wps, ours = load(out / "wps" / f"{s['name']}.json"), load(out / "ours" / f"{s['name']}.json")
        if not wps or not ours:
            missing.append(s["name"])
            continue
        results[s["name"]] = {"source": group_of(s), **compare(wps, ours)}
    header = (
        "| 样例 | 来源 | 页数 W/O | 行数 W/O | 断点一致 | 首个断点差异 | 基线max | 基线mean | 页内漂移max "
        "| 段内行距差中位 | 段间距差中位 | 首行基线差 |\n|" + "---|" * 12
    )
    lines = ["# docx 版式对照汇总（基准：WPS）", "", WORD_NOTE, "", "## 全语料分布", *distribution(results), "",
             "## 分组分布", *grouped(manifest, results), "## 采集失败", *failures(out), "",
             "## 总表", header]
    lines += [row(n, r["source"], r) for n, r in results.items()]
    worst = sorted(results.items(), key=lambda kv: badness(kv[1]), reverse=True)[: args.worst]
    lines += ["", f"## 最差 {len(worst)} 份", *[row(n, r["source"], r) for n, r in worst]]
    if missing:
        lines += ["", f"缺少采集结果：{', '.join(missing)}"]
    (out / "summary.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
    (out / "summary.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
