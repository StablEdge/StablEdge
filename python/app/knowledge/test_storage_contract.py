"""接口文档新版口径：先元数据后正文、index_truncated 标注、目录改名。"""

from __future__ import annotations

import json

import pytest

from app.credentials.testing import installed_lease
from app.knowledge import reading
from app.knowledge.client import StorageClient
from app.knowledge.fake_storage import BACKEND_URL, CONTAINER_UUID, DOC_UUID, LIBRARY_UUID, FakeStorage
from app.knowledge.search_results import INDEX_TRUNCATED_NOTE
from app.knowledge.service import run_action, write_preview
from app.knowledge.versions import read_versions

TOKEN = "sk-knowledge-contract-token"
THREAD = "thread-kb-contract"
SMALL_WINDOW = 10


@pytest.fixture(autouse=True)
def _clean_versions():
    read_versions().clear()
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield
    read_versions().clear()


async def _run(fake: FakeStorage, action: str, **args) -> str:
    async with fake.client() as http:
        return await run_action(action, args, THREAD, client=StorageClient(http))


def _patches(fake: FakeStorage) -> int:
    return sum(1 for request in fake.requests if request.method == "PATCH")


@pytest.mark.asyncio
async def test_read_fetches_metadata_before_original() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    paths = [request.url.path for request in fake.requests]
    meta_at = paths.index(f"/api/v1/storage/{DOC_UUID}")
    original_at = paths.index("/api/v1/storage")
    assert meta_at < original_at


@pytest.mark.asyncio
async def test_write_landing_between_metadata_and_body_is_caught() -> None:
    # 先取版本再读正文：期间他端写入时拿到的是「新正文 + 旧版本」，提交会被判过期而不是静默覆盖。
    fake = FakeStorage()
    fake.concurrent_write_before_original = True
    await _run(fake, "read", object_uuid=DOC_UUID)
    result = await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert "KNOWLEDGE_STALE_VERSION" in result
    assert fake.docs[DOC_UUID]["content"] == "### 他端写入\n"
    assert _patches(fake) == 0


@pytest.mark.asyncio
async def test_section_reads_keep_accumulating_across_rename(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "READ_MAX_CHARS", SMALL_WINDOW)
    fake = FakeStorage()
    total = len(fake.docs[DOC_UUID]["content"])
    await _run(fake, "read", object_uuid=DOC_UUID, offset=0)
    fake.docs[DOC_UUID]["name"] = "他人改名"
    fake.bump(DOC_UUID, content=False)
    for offset in range(SMALL_WINDOW, total, SMALL_WINDOW):
        await _run(fake, "read", object_uuid=DOC_UUID, offset=offset)
    result = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n"))
    assert result["unchanged"] is False


@pytest.mark.asyncio
async def test_list_and_search_flag_truncated_index() -> None:
    fake = FakeStorage()
    fake.docs[DOC_UUID]["index_truncated"] = True
    docs = json.loads(await _run(fake, "list", library_uuid=LIBRARY_UUID))["documents"]
    assert docs[0]["index_note"] == INDEX_TRUNCATED_NOTE
    hit = json.loads(await _run(fake, "search", query="旧段落"))["documents"][0]
    assert hit["index_note"] == INDEX_TRUNCATED_NOTE and hit["kind"] == "doc"
    fake.docs[DOC_UUID]["index_truncated"] = False
    plain = json.loads(await _run(fake, "search", query="旧段落"))["documents"][0]
    assert "index_note" not in plain


@pytest.mark.asyncio
async def test_rename_library_folder_through_preview_and_write() -> None:
    fake = FakeStorage()
    async with fake.client() as http:
        preview, error = await write_preview(
            {"action": "rename", "object_uuid": LIBRARY_UUID, "name": "产品手册v2"}, THREAD, client=StorageClient(http)
        )
    assert error == "" and preview is not None
    assert preview["object_kind"] == "folder" and preview["old_name"] == "产品手册"
    result = json.loads(await _run(fake, "rename", object_uuid=LIBRARY_UUID, name="产品手册v2"))
    assert result["renamed"]["name"] == "产品手册v2" and result["renamed"]["kind"] == "folder"
    assert fake.docs[LIBRARY_UUID]["name"] == "产品手册v2"


@pytest.mark.asyncio
async def test_rename_folder_forbidden_maps_to_forbidden() -> None:
    fake = FakeStorage(forced_status={"PATCH /documents": (403, None)})
    result = await _run(fake, "rename", object_uuid=LIBRARY_UUID, name="新库名")
    assert "KNOWLEDGE_FORBIDDEN" in result


@pytest.mark.asyncio
async def test_rename_container_folder_is_refused_locally() -> None:
    fake = FakeStorage()
    fake.docs[CONTAINER_UUID] = {
        "uuid": CONTAINER_UUID,
        "name": "文本知识库",
        "parent_uuid": "e" * 32,
        "object_kind": "folder",
        "is_dir": True,
        "updated_at": "2026-01-01T00:00:00+00:00",
        "content": "",
    }
    result = await _run(fake, "rename", object_uuid=CONTAINER_UUID, name="别的")
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "容器目录" in result
    assert _patches(fake) == 0
