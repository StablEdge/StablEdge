"""写前「读过全文」规则与写回版本记录（真实后端行为：update_content 不回 updated_at）。"""

from __future__ import annotations

import json

import pytest

from app.credentials.testing import installed_lease
from app.knowledge import reading
from app.knowledge.client import StorageClient
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, FakeStorage
from app.knowledge.service import run_action
from app.knowledge.versions import ReadVersion, ReadVersionStore, read_versions

TOKEN = "sk-knowledge-writing-token"
THREAD = "thread-kb-writing"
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
async def test_section_only_read_does_not_allow_update() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID, section="卸载")
    result = await _run(fake, "update", object_uuid=DOC_UUID, content="### 卸载\n\n新\n")
    assert "KNOWLEDGE_READ_REQUIRED" in result
    assert _patches(fake) == 0


@pytest.mark.asyncio
async def test_partial_offset_read_does_not_allow_update(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "READ_MAX_CHARS", SMALL_WINDOW)
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID, offset=SMALL_WINDOW)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert _patches(fake) == 0


@pytest.mark.asyncio
async def test_windows_covering_whole_document_allow_update(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "READ_MAX_CHARS", SMALL_WINDOW)
    fake = FakeStorage()
    total = len(fake.docs[DOC_UUID]["content"])
    offsets = list(range(0, total, SMALL_WINDOW))
    # 倒序读、最后补上开头：区间累积合并后覆盖全文才放行。
    for offset in reversed(offsets[1:]):
        await _run(fake, "read", object_uuid=DOC_UUID, offset=offset)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    await _run(fake, "read", object_uuid=DOC_UUID, offset=0)
    updated = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n"))
    assert updated["unchanged"] is False
    assert fake.docs[DOC_UUID]["content"] == "### 新\n"


@pytest.mark.asyncio
async def test_version_change_resets_accumulated_windows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(reading, "READ_MAX_CHARS", SMALL_WINDOW)
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID, offset=0)
    fake.bump(DOC_UUID)
    total = len(fake.docs[DOC_UUID]["content"])
    for offset in range(SMALL_WINDOW, total, SMALL_WINDOW):
        await _run(fake, "read", object_uuid=DOC_UUID, offset=offset)
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
async def test_consecutive_updates_succeed_without_returned_timestamp() -> None:
    fake = FakeStorage(omit_update_timestamp=True)
    await _run(fake, "read", object_uuid=DOC_UUID)
    first = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 一\n"))
    assert first["updated"]["updated_at"] == fake.docs[DOC_UUID]["updated_at"]
    second = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 二\n"))
    assert second["updated"]["updated_at"] == fake.docs[DOC_UUID]["updated_at"]
    assert fake.docs[DOC_UUID]["content"] == "### 二\n"


@pytest.mark.asyncio
async def test_update_after_own_rename_succeeds() -> None:
    fake = FakeStorage(omit_update_timestamp=True)
    await _run(fake, "read", object_uuid=DOC_UUID)
    await _run(fake, "rename", object_uuid=DOC_UUID, name="安装说明")
    updated = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n"))
    assert updated["updated"]["name"] == "安装说明"


@pytest.mark.asyncio
async def test_rename_without_read_keeps_update_blocked() -> None:
    fake = FakeStorage()
    await _run(fake, "rename", object_uuid=DOC_UUID, name="安装说明")
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")


@pytest.mark.asyncio
async def test_same_name_rename_and_same_content_update_skip_patch() -> None:
    fake = FakeStorage()
    renamed = json.loads(await _run(fake, "rename", object_uuid=DOC_UUID, name="安装指南"))
    assert renamed["unchanged"] is True and renamed["renamed"]["name"] == "安装指南"
    await _run(fake, "read", object_uuid=DOC_UUID)
    same = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=fake.docs[DOC_UUID]["content"]))
    assert same["unchanged"] is True
    assert _patches(fake) == 0


@pytest.mark.asyncio
async def test_stale_message_does_not_blame_anyone() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    fake.bump(DOC_UUID)
    result = await _run(fake, "update", object_uuid=DOC_UUID, content="### 新\n")
    assert "KNOWLEDGE_STALE_VERSION" in result and "他人" not in result


def test_store_empty_document_counts_as_full_read() -> None:
    store = ReadVersionStore()
    store.record_window(THREAD, DOC_UUID, ReadVersion("v1", "空", ""), 0, 0)
    assert store.get(THREAD, DOC_UUID) == ReadVersion("v1", "空", "")


def test_store_partial_window_is_not_full_read() -> None:
    store = ReadVersionStore()
    version = ReadVersion("v1", "文", "abcdef")
    store.record_window(THREAD, DOC_UUID, version, 0, 3)
    assert store.get(THREAD, DOC_UUID) is None
    store.record_window(THREAD, DOC_UUID, version, 3, 6)
    assert store.get(THREAD, DOC_UUID) == version


def test_store_whitespace_only_gap_still_counts_as_full_read() -> None:
    store = ReadVersionStore()
    version = ReadVersion("v1", "文", "\n\nabc\n\n  \ndef\n\n")
    store.record_window(THREAD, DOC_UUID, version, 2, 6)
    store.record_window(THREAD, DOC_UUID, version, 10, 14)
    assert store.get(THREAD, DOC_UUID) == version


def test_store_text_gap_blocks_full_read() -> None:
    store = ReadVersionStore()
    version = ReadVersion("v1", "文", "abc\nX\ndef\n")
    store.record_window(THREAD, DOC_UUID, version, 0, 4)
    store.record_window(THREAD, DOC_UUID, version, 6, 10)
    assert store.get(THREAD, DOC_UUID) is None
