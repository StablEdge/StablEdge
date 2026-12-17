"""采集 WPS（或 Word）基准：python measure_office.py --app wps --samples <清单目录> --out <输出目录> [--only a,b] [--skip-done]

清单 samples.json 每条 {name, file(相对清单目录或绝对), private?, heavy?}。每份输出 <out>/<app>/<name>.json
（页数、逐段逐行：段内偏移、页、行顶 Y、基线 Y）与 PDF / PNG；修订样例另导出 markup / original / inline 三视图。
外来文档安全规则：只读打开、不加入最近文件、不更新链接、禁宏；按批在子进程（自己新起的 WPS 实例）里跑，
每份单独计时（打开 OPEN_TIMEOUT_S，之后按页数给预算），超时按 PID 结束自己的 WPS 进程并把该文档记为
「打开失败」，其余文档换新实例继续；绝不保存。private 文档 JSON 不写正文；heavy 文档只扫前 HEAVY_PAGES 页。
"""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

OPEN_TIMEOUT_S = 60
PER_PAGE_BUDGET_S = 6
MIN_TOTAL_S = 120
BATCH_SIZE = 20  # 每个 WPS 实例最多连续量多少份，降低长时间运行后实例状态漂移的风险
HEAVY_PAGES = 5
WD_STAT_PAGES = 2


WD_REVISION_DELETE = 2
WD_REVISION_MOVED_FROM = 14


def hidden_revision_ranges(doc) -> list[tuple[int, int]]:
    """最终版不显示的修订：删除与移出。"""
    out = []
    for i in range(1, doc.Revisions.Count + 1):
        rev = doc.Revisions(i)
        if rev.Type in (WD_REVISION_DELETE, WD_REVISION_MOVED_FROM):
            out.append((rev.Range.Start, rev.Range.End))
    return out


def measure_one(session, sample: dict, sample_dir: Path, out: Path, on_open=lambda doc: None) -> dict:
    from com_lines import scan_paragraphs
    from office_views import attach_baselines, export, export_review_views
    from pdf_lines import pdf_lines

    max_pages = HEAVY_PAGES if sample.get("heavy") else None
    doc = session.open(str(sample_dir / sample["file"]))
    try:
        on_open(doc)
        name = sample["name"]
        linear = any(doc.Sections(i).PageSetup.TextColumns.Count > 1 for i in range(1, doc.Sections.Count + 1))
        review = doc.Revisions.Count > 0 or doc.Comments.Count > 0
        result = {"name": name, "app": session.name, "build": session.build, "review": review, "views": {}}
        if review and not max_pages:
            result["views"] = export_review_views(doc, out, name)
        t0 = time.time()
        result["pageCount"] = int(doc.ComputeStatistics(WD_STAT_PAGES))
        hidden = hidden_revision_ranges(doc) if review else []
        paragraphs, calls = scan_paragraphs(doc, linear, keep_text=True, max_pages=max_pages, hidden=hidden)
        final = export(doc, out / f"{name}.pdf", out / "png" / name, max_pages)
        pdf = pdf_lines(final["pdf"], max_pages)
        result["matchedBaselines"] = attach_baselines(paragraphs, [p["text"] for p in paragraphs], pdf)
        result["pdfPageCount"] = pdf["pageCount"]
        result["pageSizes"] = [[p["width"], p["height"]] for p in pdf["pages"]]
        result["views"]["final"] = final
        result["maxPages"] = max_pages
        if sample.get("private"):
            for p in paragraphs:
                p.pop("text", None)
        result["paragraphs"] = paragraphs
        result["comCalls"] = calls
        result["seconds"] = round(time.time() - t0, 1)
        return result
    finally:
        session.close(doc)


def child_main(args) -> None:
    """子进程：起自己的实例，量一份，写 JSON，收尾按 PID 清理。PID 先写到 pidfile 供父进程超时清理。"""
    from office_com import AttachedToUserInstance, OfficeSession

    batch = json.loads(Path(args.child).read_text(encoding="utf-8"))
    out = Path(args.out) / args.app
    try:
        session = OfficeSession(args.app)
    except AttachedToUserInstance as exc:
        print(f"SKIP {exc}")
        sys.exit(3)
    pidfile = Path(args.pidfile)

    def beat(name: str | None, pages: int | None) -> None:
        state = {"pids": session.own_pids, "current": name, "pages": pages, "since": time.time()}
        pidfile.write_text(json.dumps(state), encoding="utf-8")

    try:
        for sample in batch:
            beat(sample["name"], None)
            result = measure_one(session, sample, Path(args.samples), out,
                                 lambda doc, n=sample["name"]: beat(n, int(doc.ComputeStatistics(WD_STAT_PAGES))))
            (out / f"{sample['name']}.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
            print(f"{sample['name']}: pages={result['pageCount']} paras={len(result['paragraphs'])} "
                  f"baselines={result['matchedBaselines']} {result['seconds']}s", flush=True)
        beat(None, None)
    finally:
        session.shutdown()


def _limit(pages: int | None, heavy: bool) -> float:
    if pages is None:
        return OPEN_TIMEOUT_S
    return OPEN_TIMEOUT_S + max(MIN_TOTAL_S, PER_PAGE_BUDGET_S * (min(pages, HEAVY_PAGES) if heavy else pages))


def run_batch(args, batch: list[dict], out: Path) -> tuple[str | None, str]:
    """一个子进程（一个 WPS 实例）顺序量一批；某份超时或出错就结束子进程，返回 (出事的样例名, 状态)。"""
    pidfile, batchfile = out / ".batch.pids", out / ".batch.json"
    pidfile.unlink(missing_ok=True)
    batchfile.write_text(json.dumps(batch, ensure_ascii=False), encoding="utf-8")
    cmd = [sys.executable, str(Path(__file__)), "--app", args.app, "--samples", args.samples, "--out", args.out,
           "--child", str(batchfile), "--pidfile", str(pidfile)]
    proc = subprocess.Popen(cmd)
    heavy = {s["name"]: s.get("heavy", False) for s in batch}
    status, info = None, {}
    while status is None:
        try:
            code = proc.wait(timeout=1)
            status = "ok" if code == 0 else f"exit {code}"
        except subprocess.TimeoutExpired:
            info = _read_pidfile(pidfile) or info
            current = info.get("current")
            if current and time.time() - info["since"] > _limit(info.get("pages"), heavy.get(current, False)):
                status = "open-timeout" if info.get("pages") is None else "timeout"
                subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], check=False, capture_output=True)
    info = _read_pidfile(pidfile) or info
    if status != "ok":
        for pid in info.get("pids", []):
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], check=False, capture_output=True)
    pidfile.unlink(missing_ok=True)
    batchfile.unlink(missing_ok=True)
    return (None if status == "ok" else info.get("current")), status


def _read_pidfile(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", default="wps", choices=["wps", "word"])
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    ap.add_argument("--skip-done", action="store_true")
    ap.add_argument("--child", default="")
    ap.add_argument("--pidfile", default="")
    args = ap.parse_args()
    if args.child:
        child_main(args)
        return
    manifest = json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8"))
    only = {s for s in args.only.split(",") if s}
    out = Path(args.out) / args.app
    (out / "png").mkdir(parents=True, exist_ok=True)
    failures_path = out / "_failures.json"
    failures = json.loads(failures_path.read_text(encoding="utf-8")) if failures_path.exists() else {}
    todo = [s for s in manifest if not (only and s["name"] not in only)
            and not (args.skip_done and (out / f"{s['name']}.json").exists())]
    while todo:
        bad, status = run_batch(args, todo[:BATCH_SIZE], out)
        done = [s for s in todo[:BATCH_SIZE] if (out / f"{s['name']}.json").exists() and s["name"] != bad]
        for s in done:
            failures.pop(s["name"], None)
        if bad is None and status != "ok":
            bad = next((s["name"] for s in todo[:BATCH_SIZE] if s not in done), None)
        if bad:
            failures[bad] = status
            print(f"{bad}: WPS 打开失败（{status}），跳过", flush=True)
        names = {s["name"] for s in done} | ({bad} if bad else set())
        todo = [s for s in todo if s["name"] not in names]
        failures_path.write_text(json.dumps(failures, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
