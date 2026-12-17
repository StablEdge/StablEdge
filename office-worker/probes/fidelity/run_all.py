"""一条命令跑全语料对照（基准：WPS）：

    python office-worker/probes/fidelity/run_all.py --root <对照台数据根> --workspace <工作区根> [--only a,b] [--force]
        [--stages gen,corpus,model,wps,ours,fonts,compare,analyze,shots]

数据根下：samples/（自造样例）、user-samples/、real-samples/、web-samples/、corpus/samples.json（汇总清单）、
out/{model,wps,ours}/ 与 out/summary.{md,json}。默认增量：已有结果的样例跳过（--force 全部重跑）。
改了渲染代码后只需重跑 ours + compare：--stages ours,compare --force。
fonts：我方实际字体（全语料，忽略 --only）；analyze：特性矩阵逐段分析 + 行高规则拟合 + 字体替换反查 /
影响占比 + 按段落特性拆分 + 特性普查（涉及文档数 / 页数影响）+ 字符缩进规则验证；shots：批注 / 修订三联对照图（<root>/review-shots）。
"""

import argparse
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
ALL_STAGES = ["gen", "corpus", "model", "wps", "ours", "fonts", "compare", "analyze", "shots"]


def run(cmd: list[str], env: dict | None = None) -> None:
    print(f"\n$ {' '.join(cmd)}", flush=True)
    code = subprocess.run(cmd, cwd=REPO, env={**os.environ, **(env or {})}, check=False).returncode
    if code != 0:
        sys.exit(f"stage failed ({code}): {' '.join(cmd)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--workspace", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--stages", default=",".join(ALL_STAGES))
    args = ap.parse_args()
    root = Path(args.root)
    corpus, out = root / "corpus", root / "out"
    stages = [s for s in args.stages.split(",") if s]
    py, node = sys.executable, "node"
    env = {"FIDELITY_ONLY": args.only, "FIDELITY_SKIP_DONE": "" if args.force else "1"}
    if "gen" in stages:
        run([py, str(HERE / "gen" / "gen_samples.py"), str(root / "samples")])
    if "corpus" in stages:
        run([py, str(HERE / "build_corpus.py"), "--root", str(root), "--workspace", args.workspace])
    if "model" in stages:
        run([node, str(HERE / "export_inspect.mjs"), str(corpus), str(out)], env)
    if "wps" in stages:
        cmd = [py, str(HERE / "measure_office.py"), "--app", "wps", "--samples", str(corpus), "--out", str(out)]
        cmd += ["--only", args.only] if args.only else []
        cmd += [] if args.force else ["--skip-done"]
        run(cmd)
    if "ours" in stages:
        run([node, str(HERE / "measure_ours.mjs"), str(corpus), str(out)], env)
    if "fonts" in stages:
        run([node, str(HERE / "fonts_ours.mjs"), str(corpus), str(out)])
    so = ["--samples", str(corpus), "--out", str(out)]
    if "compare" in stages:
        run([py, str(HERE / "compare.py"), *so, "--worst", "8"])
    if "analyze" in stages:
        run([py, str(HERE / "analyze_labels.py"), *so])
        run([py, str(HERE / "line_rules.py"), "--out", str(out)])
        for script in ("font_subst.py", "subst_impact.py", "feature_breakdown.py", "feature_census.py", "indent_rules.py"):
            run([py, str(HERE / script), *so])
    if "shots" in stages:
        run([py, str(HERE / "review_shots.py"), *so, "--shots", str(root / "review-shots")])


if __name__ == "__main__":
    main()
