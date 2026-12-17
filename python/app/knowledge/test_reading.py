"""knowledge 读动作：分页提示、摘要、offset 越界、章节编号 / 导语 / 同名与候选、目录误传（C6–C8、C10–C13）。"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.constants import (
    PREAMBLE_INDEX,
    PREAMBLE_TITLE,
    SEARCH_DEFAULT_PAGE_SIZE,
    SEARCH_HIGHLIGHT_WINDOW_CHARS,
    SEARCH_SNIPPET_MAX_CHARS,
    SECTION_CANDIDATES_MAX_CHARS,
    SNIPPET_ELLIPSIS,
)
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, FIRST_VERSION, LIBRARY_UUID, FakeStorage
from app.knowledge.search_results import snippet
from app.knowledge.service import run_action
from app.knowledge.structure import extract_section, list_sections
from app.knowledge.versions import read_versions

TOKEN = "sk-knowledge-reading-token-789"
THREAD = "thread-kb-reading"
OTHER_LIBRARY = "2" * 32
FILE_UUID = "b" * 32
QUERY = "部署"
HIT_COUNT = 15
FILTERED_OUT = 5
HEADER_END = "\n---\n"
DUPLICATE_BODY = "导语第一行\n\n### 安装\n\nA\n\n#### 注意\n\n只在安装里\n\n### 卸载\n\nB\n\n### 安装\n\nC\n"


@pytest.fixture(autouse=True)
def _lease():
    read_versions().clear()
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield
    read_versions().clear()


async def _run(fake: FakeStorage, action: str, **args: Any) -> str:
    async with fake.client() as http:
        return await run_action(action, args, THREAD, client=StorageClient(http))


def _doc(uuid: str, name: str, content: str, *, parent: str = LIBRARY_UUID, kind: str = "doc") -> dict[str, Any]:
    return {
        "uuid": uuid,
        "name": name,
        "parent_uuid": parent,
        "object_kind": kind,
        "is_dir": False,
        "updated_at": FIRST_VERSION,
        "content": content,
        "capabilities": {"can_update": True},
    }


def _with_hits(parent_of: Any) -> FakeStorage:
    fake = FakeStorage()
    for n in range(HIT_COUNT):
        uuid = f"{n:032x}"
        fake.docs[uuid] = _doc(uuid, f"部署文档{n}", f"### {QUERY}\n\n{QUERY}说明\n", parent=parent_of(n))
    return fake


def _with_body(content: str) -> FakeStorage:
    fake = FakeStorage()
    fake.docs[DOC_UUID]["content"] = content
    return fake


def _split(text: str) -> tuple[str, str]:
    header, _, body = text.partition(HEADER_END)
    return header, body


# ---- C6 search 分页 ----


@pytest.mark.asyncio
async def test_search_reports_total_and_has_more_for_documents_and_sections() -> None:
    fake = _with_hits(lambda _n: LIBRARY_UUID)
    block_count = HIT_COUNT - 3
    fake.blocks = [
        {"object_uuid": DOC_UUID, "object_name": "安装指南", "heading_path": ["步骤"], "content_text": f"{QUERY}{n}"}
        for n in range(block_count)
    ]
    first = json.loads(await _run(fake, "search", query=QUERY))
    assert len(first["documents"]) == SEARCH_DEFAULT_PAGE_SIZE
    assert first["documents_total"] == HIT_COUNT and first["documents_has_more"] is True
    assert first["sections_total"] == block_count and first["sections_has_more"] is True
    assert first["next_page"] == 2
    assert "total_is_estimate" not in first
    second = json.loads(await _run(fake, "search", query=QUERY, page=2))
    assert len(second["documents"]) == HIT_COUNT - SEARCH_DEFAULT_PAGE_SIZE
    assert second["documents_has_more"] is False and second["sections_has_more"] is False
    assert "next_page" not in second


@pytest.mark.asyncio
async def test_search_in_library_flags_estimated_total() -> None:
    fake = _with_hits(lambda n: OTHER_LIBRARY if n < FILTERED_OUT else LIBRARY_UUID)
    result = json.loads(await _run(fake, "search", query=QUERY, library_uuid=LIBRARY_UUID))
    names = [item["name"] for item in result["documents"]]
    assert names == [f"部署文档{n}" for n in range(FILTERED_OUT, SEARCH_DEFAULT_PAGE_SIZE)]
    assert result["documents_total"] == HIT_COUNT and result["documents_has_more"] is True
    assert result["total_is_estimate"] is True and result["note"]


@pytest.mark.asyncio
async def test_search_filtered_empty_page_points_to_next_page() -> None:
    fake = _with_hits(lambda n: OTHER_LIBRARY if n < SEARCH_DEFAULT_PAGE_SIZE else LIBRARY_UUID)
    result = json.loads(await _run(fake, "search", query=QUERY, library_uuid=LIBRARY_UUID))
    assert result["documents"] == [] and result["next_page"] == 2
    assert "next_page" in result["hint"]


# ---- C7 摘要 ----


def test_snippet_drops_heading_marks_and_html() -> None:
    text = "### Docker 安装\n\n先装 <mark>Docker</mark> Desktop。"
    assert snippet(text, from_highlight=False) == "Docker 安装 先装 Docker Desktop。"
    assert snippet("C# &amp; #标签", from_highlight=False) == "C# & #标签"


def test_snippet_truncates_at_word_or_punctuation_boundary() -> None:
    words = snippet("word " * 100, from_highlight=False)
    assert words.endswith("word" + SNIPPET_ELLIPSIS) and len(words) <= SEARCH_SNIPPET_MAX_CHARS + 1
    chinese = "甲" * 290 + "，" + "乙" * 50
    assert snippet(chinese, from_highlight=False) == "甲" * 290 + "，" + SNIPPET_ELLIPSIS
    assert snippet("甲" * 400, from_highlight=False) == "甲" * SEARCH_SNIPPET_MAX_CHARS + SNIPPET_ELLIPSIS


def test_snippet_trims_partial_word_left_by_backend_window() -> None:
    prefix = "a" * (SEARCH_HIGHLIGHT_WINDOW_CHARS - 10)
    highlight = prefix + " <mark>Docker</mark> Deskt"
    assert snippet(highlight, from_highlight=True) == prefix + " Docker" + SNIPPET_ELLIPSIS
    assert snippet("<mark>x</mark>", from_highlight=True) == "x"


# ---- C8 offset ----


@pytest.mark.asyncio
async def test_offset_beyond_text_is_rejected_with_length() -> None:
    fake = FakeStorage()
    total = len(fake.docs[DOC_UUID]["content"])
    beyond = await _run(fake, "read", object_uuid=DOC_UUID, offset=99999)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in beyond and f"长度 {total}" in beyond
    assert "KNOWLEDGE_INVALID_ARGUMENT" in await _run(fake, "read", object_uuid=DOC_UUID, offset=total)
    last = await _run(fake, "read", object_uuid=DOC_UUID, offset=total - 1)
    assert f"chars={total - 1}-{total}/{total}" in last
    section = await _run(fake, "read", object_uuid=DOC_UUID, section="卸载", offset=99999)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in section and "章节长度" in section


@pytest.mark.asyncio
async def test_empty_document_reads_and_outlines_normally() -> None:
    fake = _with_body("")
    text = await _run(fake, "read", object_uuid=DOC_UUID)
    assert "chars=0-0/0" in text and "KNOWLEDGE_" not in text
    outline = json.loads(await _run(fake, "outline", object_uuid=DOC_UUID))
    assert outline["sections"] == [] and outline["hint"]


# ---- C10 / C12 编号与导语 ----


@pytest.mark.asyncio
async def test_outline_indexes_match_read_section_index() -> None:
    fake = _with_body(DUPLICATE_BODY)
    outline = json.loads(await _run(fake, "outline", object_uuid=DOC_UUID))
    sections = outline["sections"]
    assert [(item["index"], item["title"], item["level"]) for item in sections] == [
        (PREAMBLE_INDEX, PREAMBLE_TITLE, 0),
        (1, "安装", 3),
        (2, "注意", 4),
        (3, "卸载", 3),
        (4, "安装", 3),
    ]
    assert sections[2]["heading_path"] == ["安装", "注意"]
    assert outline["updated_at"] == FIRST_VERSION
    assert not any(request.method == "POST" for request in fake.requests)
    for entry in sections:
        header, body = _split(await _run(fake, "read", object_uuid=DOC_UUID, section_index=entry["index"]))
        assert f"section_index={entry['index']}" in header
        if entry["index"] != PREAMBLE_INDEX:
            assert body.startswith("#" * entry["level"] + " " + entry["title"])
    _, first = _split(await _run(fake, "read", object_uuid=DOC_UUID, section_index=1))
    assert first == "### 安装\n\nA\n\n#### 注意\n\n只在安装里\n"
    _, second = _split(await _run(fake, "read", object_uuid=DOC_UUID, section_index=4))
    assert second == "### 安装\n\nC\n"


@pytest.mark.asyncio
async def test_reading_every_section_counts_as_full_read() -> None:
    """V5-4：逐节读完、合起来覆盖全文，等同读过全文，不再要求补一次整篇 read。"""
    fake = _with_body(DUPLICATE_BODY)
    for index in range(PREAMBLE_INDEX, len(list_sections(DUPLICATE_BODY))):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    updated = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n"))
    assert updated["unchanged"] is False


@pytest.mark.asyncio
async def test_top_level_sections_without_children_cover_full_text() -> None:
    """父章节已包含子章节：读导语 + 三个顶层章节就够，不必单独读 `#### 注意`。"""
    fake = _with_body(DUPLICATE_BODY)
    for index in (PREAMBLE_INDEX, 1, 3, 4):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    assert "KNOWLEDGE_READ_REQUIRED" not in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
@pytest.mark.parametrize("read_indexes", [(1,), (PREAMBLE_INDEX, 1, 3), (1, 2, 3, 4)])
async def test_unread_section_blocks_update(read_indexes: tuple[int, ...]) -> None:
    """越权拒绝：任何一节（含导语）没读过都不能整篇提交，以免覆盖没看过的内容。"""
    fake = _with_body(DUPLICATE_BODY)
    for index in read_indexes:
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert not any(request.method == "PATCH" for request in fake.requests)


@pytest.mark.asyncio
async def test_sections_and_full_window_combine() -> None:
    """前半部分按章节读，后半部分用整篇 read 的 offset 续读，合起来也算覆盖全文。"""
    fake = _with_body(DUPLICATE_BODY)
    for index in (PREAMBLE_INDEX, 1):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    await _run(fake, "read", object_uuid=DOC_UUID, offset=DUPLICATE_BODY.index("### 卸载"))
    assert "KNOWLEDGE_READ_REQUIRED" not in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
async def test_section_reads_reset_when_document_changes() -> None:
    """版本变了，之前逐节读的记录作废：读一半时文档被改，再读剩下的也不够。"""
    fake = _with_body(DUPLICATE_BODY)
    for index in (PREAMBLE_INDEX, 1):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    fake.bump(DOC_UUID)
    for index in (3, 4):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
async def test_crlf_document_sections_cover_full_text() -> None:
    fake = _with_body(DUPLICATE_BODY.replace("\n", "\r\n"))
    for index in (PREAMBLE_INDEX, 1, 3, 4):
        await _run(fake, "read", object_uuid=DOC_UUID, section_index=index)
    assert "KNOWLEDGE_READ_REQUIRED" not in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
async def test_preamble_reads_with_index_zero_or_its_title() -> None:
    fake = _with_body(DUPLICATE_BODY)
    _, body = _split(await _run(fake, "read", object_uuid=DOC_UUID, section_index=PREAMBLE_INDEX))
    assert body == "导语第一行\n"
    header, same = _split(await _run(fake, "read", object_uuid=DOC_UUID, section=PREAMBLE_TITLE))
    assert same == body and f"section_index={PREAMBLE_INDEX}" in header


@pytest.mark.asyncio
async def test_index_zero_without_preamble_reports_missing() -> None:
    result = await _run(FakeStorage(), "read", object_uuid=DOC_UUID, section_index=PREAMBLE_INDEX)
    assert "KNOWLEDGE_SECTION_NOT_FOUND" in result and "导语" in result and "1: 步骤" in result
    outline = json.loads(await _run(FakeStorage(), "outline", object_uuid=DOC_UUID))
    assert outline["sections"][0]["index"] == 1


@pytest.mark.asyncio
async def test_same_named_sections_require_index_but_path_disambiguates() -> None:
    fake = _with_body(DUPLICATE_BODY)
    result = await _run(fake, "read", object_uuid=DOC_UUID, section="安装")
    assert "KNOWLEDGE_SECTION_AMBIGUOUS" in result and "1: 安装" in result and "4: 安装" in result
    header, body = _split(await _run(fake, "read", object_uuid=DOC_UUID, section="安装 > 注意"))
    assert "section_index=2" in header and body.startswith("#### 注意")


@pytest.mark.asyncio
async def test_section_and_index_are_mutually_exclusive() -> None:
    fake = FakeStorage()
    result = await _run(fake, "read", object_uuid=DOC_UUID, section="步骤", section_index=1)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "section_index" in result
    assert not fake.requests


@pytest.mark.asyncio
async def test_section_index_out_of_range_lists_candidates() -> None:
    result = await _run(FakeStorage(), "read", object_uuid=DOC_UUID, section_index=9)
    assert "KNOWLEDGE_SECTION_NOT_FOUND" in result
    assert "section_index=9" in result and "1: 步骤" in result and "2: 卸载" in result


# ---- C11 候选与包含匹配 ----


@pytest.mark.asyncio
async def test_missing_title_lists_all_headings() -> None:
    result = await _run(FakeStorage(), "read", object_uuid=DOC_UUID, section="没有")
    assert "KNOWLEDGE_SECTION_NOT_FOUND" in result and "1: 步骤；2: 卸载" in result


@pytest.mark.asyncio
async def test_unique_partial_title_match_is_returned_and_flagged() -> None:
    fake = _with_body("### 第一步：安装依赖\n\nnpm i\n\n### 卸载\n\n删除即可\n")
    header, body = _split(await _run(fake, "read", object_uuid=DOC_UUID, section="安装依赖"))
    assert "section_matched=partial" in header and "section_query=安装依赖" in header
    assert "section_index=1" in header
    assert body == "### 第一步：安装依赖\n\nnpm i\n"


@pytest.mark.asyncio
async def test_ambiguous_partial_match_lists_only_partial_candidates() -> None:
    fake = _with_body("### 安装 A\n\nx\n\n### 安装 B\n\ny\n\n### 卸载\n\nz\n")
    result = await _run(fake, "read", object_uuid=DOC_UUID, section="安装")
    assert "KNOWLEDGE_SECTION_NOT_FOUND" in result
    assert "1: 安装 A" in result and "2: 安装 B" in result and "卸载" not in result


@pytest.mark.asyncio
async def test_candidate_list_is_capped() -> None:
    heading_count = 200
    fake = _with_body("".join(f"### 章节{n}\n\n正文\n\n" for n in range(heading_count)))
    result = await _run(fake, "read", object_uuid=DOC_UUID, section="没有")
    assert f"等共 {heading_count} 个" in result
    assert len(result) < SECTION_CANDIDATES_MAX_CHARS + 500


# ---- C13 / 上传文件 ----


@pytest.mark.asyncio
async def test_outline_on_library_folder_points_to_list() -> None:
    result = await _run(FakeStorage(), "outline", object_uuid=LIBRARY_UUID)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "list" in result


@pytest.mark.asyncio
async def test_outline_of_uploaded_file_uses_server_outline_without_index() -> None:
    fake = FakeStorage()
    fake.docs[FILE_UUID] = _doc(FILE_UUID, "说明.md", "### 步骤\n", kind="file")
    result = json.loads(await _run(fake, "outline", object_uuid=FILE_UUID))
    assert result["sections"][0]["title"] == "步骤" and "index" not in result["sections"][0]
    assert result["note"]


# ---- structure ----


def test_list_sections_skips_fenced_code_and_builds_paths() -> None:
    body = "### 用法\n\n```bash\n# 注释\n### 也不是\n```\n\n#### 参数\n\n### 下一节\n"
    assert [(item.index, item.title, item.heading_path) for item in list_sections(body)] == [
        (1, "用法", ("用法",)),
        (2, "参数", ("用法", "参数")),
        (3, "下一节", ("下一节",)),
    ]


def test_list_sections_treats_headingless_text_as_preamble() -> None:
    assert [(item.index, item.title) for item in list_sections("只有正文\n")] == [(PREAMBLE_INDEX, PREAMBLE_TITLE)]
    assert list_sections("") == [] and list_sections("\n\n") == []


def test_extract_section_still_returns_first_match() -> None:
    assert extract_section(DUPLICATE_BODY, "安装") == "### 安装\n\nA\n\n#### 注意\n\n只在安装里\n"
