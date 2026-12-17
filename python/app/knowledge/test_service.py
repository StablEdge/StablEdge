from __future__ import annotations

import json
import logging

import httpx
import pytest

from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.fake_storage import (
    BACKEND_URL,
    CONTAINER_UUID,
    DOC_UUID,
    HIDDEN_UUID,
    LIBRARY_UUID,
    NEW_DOC_UUID,
    FakeStorage,
)
from app.knowledge.service import run_action, write_preview
from app.knowledge.versions import read_versions

TOKEN = "sk-knowledge-secret-token-123"
THREAD = "thread-kb"


@pytest.fixture(autouse=True)
def _clean_versions():
    read_versions().clear()
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield
    read_versions().clear()


async def _run(fake: FakeStorage, action: str, **args) -> str:
    async with fake.client() as http:
        return await run_action(action, args, THREAD, client=StorageClient(http))


@pytest.mark.asyncio
async def test_requests_carry_lease_url_and_bearer_token() -> None:
    fake = FakeStorage()
    await _run(fake, "search", query="旧段落")
    request = fake.requests[0]
    assert str(request.url) == f"{BACKEND_URL}/api/v1/storage/documents"
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"


@pytest.mark.asyncio
async def test_list_walks_entry_container_and_libraries() -> None:
    result = json.loads(await _run(FakeStorage(), "list"))
    entry = result["entries"][0]
    assert entry["container_uuid"] == CONTAINER_UUID
    assert entry["libraries"] == [{"library_uuid": LIBRARY_UUID, "name": "产品手册", "can_create_doc": True}]
    docs = json.loads(await _run(FakeStorage(), "list", library_uuid=LIBRARY_UUID))["documents"]
    assert docs[0]["object_uuid"] == DOC_UUID and docs[0]["editable"] is True


@pytest.mark.asyncio
async def test_search_strips_html_and_hints_when_empty() -> None:
    hit = json.loads(await _run(FakeStorage(), "search", query="旧段落", library_uuid=LIBRARY_UUID))
    assert hit["documents"][0]["snippet"] == "x"
    miss = json.loads(await _run(FakeStorage(), "search", query="不存在的词"))
    assert "且" in miss["hint"]


@pytest.mark.asyncio
async def test_read_returns_original_and_section() -> None:
    fake = FakeStorage()
    full = await _run(fake, "read", object_uuid=DOC_UUID)
    assert "updated_at=2026-01-01T00:00:00+00:00" in full
    assert full.endswith("删除即可\n")
    section = await _run(fake, "read", object_uuid=DOC_UUID, section="卸载")
    assert section.endswith("### 卸载\n\n删除即可\n")
    missing = await _run(fake, "read", object_uuid=DOC_UUID, section="没有")
    assert "KNOWLEDGE_SECTION_NOT_FOUND" in missing


@pytest.mark.asyncio
async def test_read_library_assembles_heading_convention() -> None:
    text = await _run(FakeStorage(), "read", library_uuid=LIBRARY_UUID)
    assert "## 安装指南\n\n### 步骤" in text


@pytest.mark.asyncio
async def test_update_without_read_is_rejected() -> None:
    fake = FakeStorage()
    result = await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert "KNOWLEDGE_READ_REQUIRED" in result
    assert not any(request.method == "PATCH" for request in fake.requests)


@pytest.mark.asyncio
async def test_update_after_concurrent_change_is_rejected() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    fake.bump(DOC_UUID)
    result = await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert "KNOWLEDGE_STALE_VERSION" in result
    assert fake.docs[DOC_UUID]["content"].startswith("### 步骤")


@pytest.mark.asyncio
async def test_update_after_read_succeeds_and_tracks_new_version() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    first = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n"))
    assert first["updated"]["object_uuid"] == DOC_UUID
    second = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 再改\n"))
    assert second["updated"]["object_uuid"] == DOC_UUID
    assert fake.docs[DOC_UUID]["content"] == "### 再改\n"


@pytest.mark.asyncio
async def test_reserved_headings_are_rejected_before_any_write() -> None:
    fake = FakeStorage()
    created = await _run(fake, "create", library_uuid=LIBRARY_UUID, name="新文档", content="## 文档名\n正文")
    assert "KNOWLEDGE_HEADING_RESERVED" in created
    await _run(fake, "read", object_uuid=DOC_UUID)
    updated = await _run(fake, "update", object_uuid=DOC_UUID, content="# 知识库\n")
    assert "KNOWLEDGE_HEADING_RESERVED" in updated
    assert not any(
        request.method in {"PATCH", "POST"} and request.url.path.endswith("storage") for request in fake.requests
    )


@pytest.mark.asyncio
async def test_create_then_update_without_extra_read() -> None:
    fake = FakeStorage()
    created = json.loads(await _run(fake, "create", library_uuid=LIBRARY_UUID, name="新文档", content="### 一\n"))
    assert created["created"]["object_uuid"] == NEW_DOC_UUID
    updated = json.loads(await _run(fake, "update", object_uuid=NEW_DOC_UUID, content="### 二\n"))
    assert updated["updated"]["object_uuid"] == NEW_DOC_UUID


@pytest.mark.asyncio
async def test_rename_carries_read_version_forward() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    renamed = json.loads(await _run(fake, "rename", object_uuid=DOC_UUID, name="安装说明"))
    assert renamed["renamed"]["name"] == "安装说明"
    updated = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### x\n"))
    assert updated["updated"]["name"] == "安装说明"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "biz", "code"),
    [
        (404, None, "KNOWLEDGE_NOT_FOUND"),
        (403, 4501, "KNOWLEDGE_REAL_NAME_REQUIRED"),
        (403, 5501, "KNOWLEDGE_POLICY_DENIED"),
        (403, None, "KNOWLEDGE_FORBIDDEN"),
        (409, None, "KNOWLEDGE_NAME_CONFLICT"),
        (413, None, "KNOWLEDGE_QUOTA_EXCEEDED"),
        (422, None, "KNOWLEDGE_INVALID_ARGUMENT"),
        (503, None, "KNOWLEDGE_UNAVAILABLE"),
    ],
)
async def test_error_mapping_never_leaks_server_message(status: int, biz: int | None, code: str) -> None:
    fake = FakeStorage(forced_status={"POST /documents": (status, biz)})
    result = await _run(fake, "search", query="旧段落")
    assert code in result
    assert "secret detail" not in result


@pytest.mark.asyncio
async def test_not_found_wording_does_not_reveal_existence() -> None:
    result = await _run(FakeStorage(), "read", object_uuid=HIDDEN_UUID)
    assert "不存在或无权访问" in result


@pytest.mark.asyncio
async def test_unauthorized_refreshes_lease_once_then_reports_auth() -> None:
    fake = FakeStorage(forced_status={"POST /documents": (401, None)})
    result = await _run(fake, "search", query="旧段落")
    assert "KNOWLEDGE_AUTH_REQUIRED" in result


@pytest.mark.asyncio
async def test_token_never_appears_in_results_or_logs(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    def explode(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"failed with {request.headers['Authorization']}")

    async with httpx.AsyncClient(transport=httpx.MockTransport(explode)) as http:
        result = await run_action("outline", {"object_uuid": DOC_UUID}, THREAD, client=StorageClient(http))
    fake = FakeStorage(forced_status={"GET /folders": (500, None)})
    second = await _run(fake, "list")
    for text in (result, second, caplog.text):
        assert TOKEN not in text
    assert "KNOWLEDGE_UNAVAILABLE" in result


@pytest.mark.asyncio
async def test_write_preview_renders_block_diff_and_checks_version() -> None:
    fake = FakeStorage()
    async with fake.client() as http:
        client = StorageClient(http)
        preview, error = await write_preview(
            {"action": "update", "object_uuid": DOC_UUID, "content": "x"}, THREAD, client=client
        )
        assert preview is None and "KNOWLEDGE_READ_REQUIRED" in error
        await run_action("read", {"object_uuid": DOC_UUID}, THREAD, client=client)
        new_body = "### 步骤\n\n新段落\n\n### 卸载\n\n删除即可\n"
        preview, error = await write_preview(
            {"action": "update", "object_uuid": DOC_UUID, "content": new_body}, THREAD, client=client
        )
        assert error == ""
        assert preview is not None
        assert preview["hunks"] == [
            {"before": "旧段落", "after": "新段落", "before_truncated": False, "after_truncated": False}
        ]
        renamed, _ = await write_preview(
            {"action": "rename", "object_uuid": DOC_UUID, "name": "新名"}, THREAD, client=client
        )
        assert renamed == {
            "action": "rename",
            "object_uuid": DOC_UUID,
            "object_kind": "doc",
            "old_name": "安装指南",
            "new_name": "新名",
        }
    assert not any(request.method == "PATCH" for request in fake.requests)
