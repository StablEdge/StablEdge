"""汇总全语料清单：python build_corpus.py --root <对照台数据根>  →  <root>/corpus/samples.json

来源（都只读引用，不复制进仓库；非自造文档一律 private，基准 JSON 不带正文）：
- synthetic：<root>/samples/samples.json（gen_samples.py 生成的最小样例）
- user：<root>/user-samples/*.docx
- local：<root>/corpus/local-real.json 列出的本机真实文档（[[别名, 相对工作区根的路径], …]，清单只放在仓库外），
  先复制到 <root>/real-samples/ 再用（原件不动）；清单不存在就跳过 local 来源
- web：<root>/web-samples/selected.json（真实公文 + 公开测试集，heavy 只做冒烟）
- review：<root>/web-samples/corpus-index.json 里按文件名挑的修订/批注测试文档（REVIEW_PICKS）
"""

import argparse
import json
import re
import shutil
from pathlib import Path

LOCAL_REAL_LIST = "local-real.json"
REVIEW_PICKS = [
    "delins.docx", "Tika-792.docx", "redline-table.docx", "CT-formatted-deletion.docx", "merge_hidden_redline.docx",
    "tdf104797.docx", "CommentReply.docx", "CommentDone.docx", "comments-rich-para.docx", "redline-range-comment.docx",
    "tdf123054.docx", "paragraphWithComments.docx", "testComment.docx", "TC-table-DnD-move.docx",
    "tdf157596_paragraph_numbering.docx", "tdf116084.docx", "del-then-format.docx", "tdf105485.docx",
]
SAFE_NAME = re.compile(r"[^A-Za-z0-9_]+")


def short(stem: str, limit: int = 28) -> str:
    return SAFE_NAME.sub("_", stem)[:limit].strip("_")


def local_real(root: Path) -> list[tuple[str, str]]:
    """本机真实文档清单（仓库外）；没有清单时返回空表，local 来源整体跳过。"""
    path = root / "corpus" / LOCAL_REAL_LIST
    if not path.exists():
        return []
    return [(str(alias), str(rel)) for alias, rel in json.loads(path.read_text(encoding="utf-8"))]


def entry(name: str, path: Path, source: str, **extra) -> dict:
    return {"name": name, "file": str(path), "source": source, "private": source != "synthetic", **extra}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--workspace", required=True, help="local-real.json 里相对路径的根（工作区根目录）")
    args = ap.parse_args()
    root, ws = Path(args.root), Path(args.workspace)
    out: list[dict] = []
    for s in json.loads((root / "samples" / "samples.json").read_text(encoding="utf-8")):
        out.append(entry(s["name"], root / "samples" / s["file"], "synthetic", desc=s.get("desc", ""),
                         review=s.get("review", False), labels=s.get("labels")))
    for i, f in enumerate(sorted((root / "user-samples").glob("*.docx")), 1):
        out.append(entry(f"u{i}_{short(f.stem)}", f, "user", review=True))
    real_dir = root / "real-samples"
    real_dir.mkdir(exist_ok=True)
    for alias, rel in local_real(root):
        src, dst = ws / rel, real_dir / f"{alias}.docx"
        if src.exists() and not dst.exists():
            shutil.copy2(src, dst)
        if dst.exists():
            out.append(entry(f"r_{alias}", dst, "local"))
    web = root / "web-samples"
    seen = set()
    for s in json.loads((web / "selected.json").read_text(encoding="utf-8")):
        stem = Path(s["path"]).stem
        name = f"w_{stem[:8]}" if s["group"] == "real" else f"t_{short(stem)}"
        seen.add(Path(s["path"]).name)
        out.append(entry(name, web / s["path"], "web-real" if s["group"] == "real" else f"web-{s['group']}",
                         heavy=s.get("heavy", False), savedBy="wps" if s.get("wps") else "word",
                         review=any(f.startswith(("rev_", "comment")) for f in s.get("features", []))))
    index = {Path(i["path"]).name: i for i in json.loads((web / "corpus-index.json").read_text(encoding="utf-8"))}
    for pick in REVIEW_PICKS:
        if pick in index and pick not in seen:
            out.append(entry(f"v_{short(Path(pick).stem)}", web / index[pick]["path"], f"web-{index[pick]['group']}", review=True))
    names = [e["name"] for e in out]
    dup = {n for n in names if names.count(n) > 1}
    assert not dup, f"duplicate names: {dup}"
    (root / "corpus").mkdir(exist_ok=True)
    (root / "corpus" / "samples.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"corpus: {len(out)} entries -> {root / 'corpus' / 'samples.json'}")


if __name__ == "__main__":
    main()
