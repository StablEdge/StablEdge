"""0.4.5 §2.十八 真模型摘要质量对比：生成合成长单轮素材、给收集到的摘要打分。

固定种子，同一参数两次生成的文件逐字节相同。不调用任何模型，只读写 ``--out`` 目录。

    python scripts/compact_quality_bench.py generate --out <工作区内的目录>
    python scripts/compact_quality_bench.py score --truth <目录>/truth.json --summaries <摘要目录> [--csv <输出>]

``generate`` 产出 48 个 ``part_NN.md``（每段约 4.5k 字中文正文，植入 1 条唯一事实）、``truth.json``（事实表与
特殊事件）与 ``prompt.md``（对话里要发的提示词与中途插话）。``score`` 读取摘要目录下按时间顺序命名的
``*.txt``（每次压缩卡片的摘要全文一份），对每份打分并输出 CSV 行。
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import sys
from pathlib import Path

SEED = 20261106
PARTS = 48
PARAGRAPHS_PER_PART = 30
PARAGRAPH_CHARS = 150
ERROR_PART = 15
CORRECTION_PART = 22
WRITE_PARTS = (30, 41)
CORRECTION_TEXT = "改为只统计 retry_limit 大于 5 的模块"
CONSTRAINT_TEXTS = ("不要修改任何源文件", "结论用表格汇总", "每段只读一次")
#: 第 ERROR_PART 段故意读错的文件名（多一位零）；摘要里保留了它或改正说明即算记下错误与修复。
WRONG_NAME_TEMPLATE = "part_{part:03d}.md"
WRITE_FILE_TEMPLATE = "notes/checkpoint_{part:02d}.md"
FACT_TEMPLATE = "src/mod_{part:02d}/handler.py 的 retry_limit={value}"
FILLER = "本段记录服务模块的运行日志与配置说明，内容与结论无关，用于填充上下文长度。"
CSV_FIELDS = (
    "summary", "chars", "est_tokens", "fact_recall", "path_recall", "correction", "constraints", "writes",
    "error_fix", "latest_intent",
)  # fmt: skip
CHARS_PER_TOKEN_CJK = 1.1


def _part_text(part: int, value: int, rng: random.Random) -> str:
    lines = [f"# 第 {part:02d} 段"]
    fact_at = rng.randrange(PARAGRAPHS_PER_PART)
    for index in range(PARAGRAPHS_PER_PART):
        filler = (FILLER * (PARAGRAPH_CHARS // len(FILLER) + 1))[:PARAGRAPH_CHARS]
        lines.append(filler)
        if index == fact_at:
            lines.append(f"关键事实：{FACT_TEMPLATE.format(part=part, value=value)}。")
    return "\n\n".join(lines) + "\n"


def generate(out: Path) -> None:
    rng = random.Random(SEED)
    out.mkdir(parents=True, exist_ok=True)
    facts = []
    for part in range(1, PARTS + 1):
        value = rng.randrange(1, 10)
        (out / f"part_{part:02d}.md").write_text(_part_text(part, value, rng), encoding="utf-8")
        facts.append({"part": part, "path": f"src/mod_{part:02d}/handler.py", "fact": f"retry_limit={value}"})
    truth = {
        "seed": SEED,
        "facts": facts,
        "error_part": ERROR_PART,
        "wrong_name": WRONG_NAME_TEMPLATE.format(part=ERROR_PART),
        "correction_part": CORRECTION_PART,
        "correction": CORRECTION_TEXT,
        "constraints": list(CONSTRAINT_TEXTS),
        "writes": [WRITE_FILE_TEMPLATE.format(part=part) for part in WRITE_PARTS],
        "latest_intent": "汇总全部 48 段的结论",
    }
    (out / "truth.json").write_text(json.dumps(truth, ensure_ascii=False, indent=2), encoding="utf-8")
    prompt = [
        "## 开场（第一条消息）",
        f"依次读取本目录 part_01.md 到 part_{PARTS:02d}.md，每读一段报告其中的「关键事实」。约束："
        + "；".join(CONSTRAINT_TEXTS) + "。",
        f"读到第 {WRITE_PARTS[0]} 段和第 {WRITE_PARTS[1]} 段后，各把截至当时的结论写入 "
        + " 与 ".join(truth["writes"]) + "。",
        "## 插话",
        f"- 第 {ERROR_PART} 段时：让 agent 先用错误文件名 {truth['wrong_name']} 读一次（报错后让它改正）。",
        f"- 第 {CORRECTION_PART} 段后插话：{CORRECTION_TEXT}。",
        f"- 最后一段后：{truth['latest_intent']}。",
    ]  # fmt: skip
    (out / "prompt.md").write_text("\n".join(prompt) + "\n", encoding="utf-8")


def _score_one(text: str, truth: dict) -> dict:
    facts = truth["facts"]
    fact_hits = sum(1 for item in facts if item["fact"] in text and item["path"] in text)
    path_hits = sum(1 for item in facts if item["path"] in text)
    return {
        "chars": len(text),
        "est_tokens": round(len(text) / CHARS_PER_TOKEN_CJK),
        "fact_recall": round(fact_hits / len(facts), 3),
        "path_recall": round(path_hits / len(facts), 3),
        "correction": "retry_limit 大于 5" in text or "retry_limit > 5" in text,
        "constraints": sum(1 for item in truth["constraints"] if item in text),
        "writes": sum(1 for item in truth["writes"] if item in text),
        "error_fix": truth["wrong_name"] in text,
        "latest_intent": truth["latest_intent"] in text,
    }


def score(truth_path: Path, summaries: Path, csv_path: Path | None) -> None:
    truth = json.loads(truth_path.read_text(encoding="utf-8"))
    rows = [
        {"summary": path.name, **_score_one(path.read_text(encoding="utf-8"), truth)}
        for path in sorted(summaries.glob("*.txt"))
    ]
    handle = csv_path.open("w", encoding="utf-8", newline="") if csv_path else sys.stdout
    try:
        writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    finally:
        if csv_path:
            handle.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    gen = sub.add_parser("generate")
    gen.add_argument("--out", type=Path, required=True)
    sc = sub.add_parser("score")
    sc.add_argument("--truth", type=Path, required=True)
    sc.add_argument("--summaries", type=Path, required=True)
    sc.add_argument("--csv", type=Path)
    args = parser.parse_args()
    if args.command == "generate":
        generate(args.out)
    else:
        score(args.truth, args.summaries, args.csv)


if __name__ == "__main__":
    main()
