from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agent.team import knowledge
from app.agent.team.constants import KNOWLEDGE_INDEX_FILE, KNOWLEDGE_SEGMENT_CHARS
from app.agent.team.inbox_route import router
from app.agent.team.knowledge_tool import create_role_knowledge_tool
from app.config import config

TEAM_META = {"metadata": {"team": {"lead": {"id": "lead", "name": "组长"}, "members": [{"id": "reader"}]}}}


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(config, "user_root", str(tmp_path))
    return tmp_path


def _put(root: Path, role: str, name: str, content: bytes) -> Path:
    folder = root / "team" / "roles" / role / "knowledge"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(content)
    return path


def test_segments_pack_paragraphs_and_cut_long_ones() -> None:
    long = "长" * (KNOWLEDGE_SEGMENT_CHARS + 10)
    segments = knowledge.split_segments(f"第一段\n\n第二段\n\n{long}\n\n尾巴")
    assert segments[0] == "第一段\n\n第二段"
    assert len(segments[1]) == KNOWLEDGE_SEGMENT_CHARS
    assert segments[2:] == ["长" * 10 + "\n\n尾巴"]


def test_index_is_incremental_and_marks_unreadable_files(root: Path) -> None:
    notes = _put(root, "reader", "规范.md", "接口命名用 kebab-case。".encode())
    _put(root, "reader", "图片.png", b"\x89PNG\x00\x00")
    _put(root, "reader", ".x.partial", b"temp")
    files = knowledge.build_index("reader")
    assert files["规范.md"]["readable"] is True and files["图片.png"]["readable"] is False
    assert ".x.partial" not in files
    index = json.loads((root / "team/roles/reader" / KNOWLEDGE_INDEX_FILE).read_text(encoding="utf-8"))
    assert index["files"]["规范.md"]["size"] == notes.stat().st_size
    notes.write_bytes("接口命名改用 snake_case。".encode())
    os.utime(notes, ns=(notes.stat().st_atime_ns, notes.stat().st_mtime_ns + 1_000_000))
    assert "snake_case" in knowledge.read("reader", "规范.md")["text"]
    notes.unlink()
    assert "规范.md" not in knowledge.build_index("reader")


def test_search_ranks_hits_and_read_pages_through_segments(root: Path) -> None:
    body = "\n\n".join(["无关内容" * 200, "部署流程：先跑迁移再发版。" * 20, "其他" * 300])
    _put(root, "reader", "运维手册.txt", body.encode())
    _put(root, "reader", "杂记.txt", "今天天气不错".encode())
    hits = knowledge.search("reader", "部署流程")
    assert hits[0]["file"] == "运维手册.txt" and "部署流程" in hits[0]["snippet"]
    assert all(hit["file"] != "杂记.txt" for hit in hits)
    page = knowledge.read("reader", "运维手册.txt", hits[0]["segment"], 2)
    assert page["total"] >= 3 and "部署流程" in page["text"]
    assert knowledge.read("reader", "不存在.txt") is None
    assert knowledge.search("lead", "部署") == []


@pytest.mark.asyncio
async def test_tool_reads_only_its_own_role_folder(root: Path) -> None:
    _put(root, "reader", "a.md", "读者的资料：结论 A".encode())
    _put(root, "lead", "b.md", "组长的资料：结论 B".encode())
    member = create_role_knowledge_tool("reader")
    assert "a.md" in await member.ainvoke({"action": "list"})
    assert "b.md" not in await member.ainvoke({"action": "search", "query": "结论 B"})
    lead = create_role_knowledge_tool()
    found = json.loads(await lead.ainvoke({"action": "search", "query": "组长"}, config=TEAM_META))
    assert [hit["file"] for hit in found["hits"]] == ["b.md"]
    assert (await lead.ainvoke({"action": "list"})).startswith("Error:")
    assert (await member.ainvoke({"action": "read", "file": "b.md"})).startswith("Error:")


def test_index_route_reports_counts(root: Path) -> None:
    _put(root, "reader", "a.md", "内容".encode())
    _put(root, "reader", "b.doc", b"\xd0\xcf\x11\xe0")
    app = FastAPI()
    app.include_router(router)
    client = TestClient(app)
    assert client.post("/team/role-knowledge/index", json={"role_id": "reader"}).json() == {"files": 2, "readable": 1}
    assert client.post("/team/role-knowledge/index", json={"role_id": "../x"}).status_code == 422
