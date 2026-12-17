"""写入前提：请求体 `expected_updated_at`（接口文档 §5.2）与 409 的三类区分。

update_content 带正文版本 `content_updated_at`，rename 带对象版本 `updated_at`；不再发送自造请求头。
版本不一致是 409 + code=5502 + `data.error=STORAGE_VERSION_CONFLICT`，同名是 409 + code=409 + data=null。
"""

from __future__ import annotations

import json

import httpx
import pytest

from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient, classify_failure
from app.knowledge.constants import (
    BIZ_CODE_VERSION_CONFLICT,
    FIELD_EXPECTED_UPDATED_AT,
    HTTP_STATUS_CONFLICT,
    UB_ERROR_VERSION_CONFLICT,
)
from app.knowledge.errors import KnowledgeErrorCode
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, FIRST_VERSION, LIBRARY_UUID, FakeStorage
from app.knowledge.service import run_action
from app.knowledge.versions import ReadVersion, read_versions

TOKEN = "sk-knowledge-write-version-token"
THREAD = "thread-kb-write-version"
NEW_CONTENT = "### 步骤\n\n新段落\n"
LEGACY_HEADER = "X-Expected-Updated-At"


@pytest.fixture(autouse=True)
def _clean_versions():
    read_versions().clear()
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield
    read_versions().clear()


async def _run(fake: FakeStorage, action: str, **args) -> str:
    async with fake.client() as http:
        return await run_action(action, args, THREAD, client=StorageClient(http))


def _patch_requests(fake: FakeStorage) -> list[httpx.Request]:
    return [request for request in fake.requests if request.method == "PATCH"]


def _body(request: httpx.Request) -> dict:
    return json.loads(request.content)


@pytest.mark.asyncio
async def test_update_sends_content_version_in_body_not_header() -> None:
    fake = FakeStorage()
    fake.bump(DOC_UUID, content=False)  # 让 updated_at 与 content_updated_at 不同，确认取的是正文版本
    await _run(fake, "read", object_uuid=DOC_UUID)
    await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    (patch,) = _patch_requests(fake)
    assert LEGACY_HEADER not in patch.headers
    body = _body(patch)
    assert body[FIELD_EXPECTED_UPDATED_AT] == FIRST_VERSION
    assert set(body) == {"op", "object_uuid", "content_md", FIELD_EXPECTED_UPDATED_AT}


@pytest.mark.asyncio
async def test_rename_sends_object_version_in_body() -> None:
    fake = FakeStorage()
    fake.bump(DOC_UUID, content=False)
    object_version = fake.docs[DOC_UUID]["updated_at"]
    await _run(fake, "rename", object_uuid=DOC_UUID, name="新名")
    (patch,) = _patch_requests(fake)
    assert LEGACY_HEADER not in patch.headers
    assert _body(patch)[FIELD_EXPECTED_UPDATED_AT] == object_version
    assert fake.docs[DOC_UUID]["name"] == "新名"


@pytest.mark.asyncio
async def test_move_payload_never_carries_precondition() -> None:
    fake = FakeStorage()
    async with fake.client() as http:
        client = StorageClient(http)
        await client.edit_document(
            {"op": "move", "object_uuid": DOC_UUID, "parent_uuid": LIBRARY_UUID}, expected_updated_at=FIRST_VERSION
        )
    (patch,) = _patch_requests(fake)
    assert FIELD_EXPECTED_UPDATED_AT not in _body(patch)


@pytest.mark.asyncio
async def test_version_without_timezone_is_not_sent() -> None:
    fake = FakeStorage()
    naive = "2026-01-01T00:00:00"
    fake.docs[DOC_UUID]["content_updated_at"] = naive
    await _run(fake, "read", object_uuid=DOC_UUID)
    await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    (patch,) = _patch_requests(fake)
    assert FIELD_EXPECTED_UPDATED_AT not in _body(patch)


@pytest.mark.asyncio
async def test_version_string_is_passed_through_verbatim() -> None:
    fake = FakeStorage()
    raw = "2026-01-01T08:00:00.123456+08:00"
    fake.docs[DOC_UUID]["content_updated_at"] = raw
    await _run(fake, "read", object_uuid=DOC_UUID)
    await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    assert _body(_patch_requests(fake)[0])[FIELD_EXPECTED_UPDATED_AT] == raw


@pytest.mark.asyncio
async def test_backend_conflict_does_not_overwrite_and_requires_reread() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    fake.concurrent_write_before_patch = True
    result = await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    assert "KNOWLEDGE_STALE_VERSION" in result and "retryable=true" in result
    assert "secret detail" not in result
    assert fake.docs[DOC_UUID]["content"] == "### 他端写入\n"
    assert len(_patch_requests(fake)) == 1
    # 冲突后读记录作废：不重新 read 不能再提交。
    assert "KNOWLEDGE_READ_REQUIRED" in await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    assert len(_patch_requests(fake)) == 1


@pytest.mark.asyncio
async def test_reread_after_conflict_allows_update() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    fake.concurrent_write_before_patch = True
    await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT)
    await _run(fake, "read", object_uuid=DOC_UUID)
    result = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT))
    assert result["unchanged"] is False and fake.docs[DOC_UUID]["content"] == NEW_CONTENT


@pytest.mark.asyncio
async def test_rename_by_others_does_not_stale_content_write() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    fake.docs[DOC_UUID]["name"] = "他人改的名字"
    fake.bump(DOC_UUID, content=False)
    result = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT))
    assert result["unchanged"] is False
    assert fake.docs[DOC_UUID]["content"] == NEW_CONTENT


@pytest.mark.asyncio
async def test_own_rename_then_update_is_not_stale() -> None:
    fake = FakeStorage()
    await _run(fake, "read", object_uuid=DOC_UUID)
    await _run(fake, "rename", object_uuid=DOC_UUID, name="安装说明")
    assert fake.docs[DOC_UUID]["updated_at"] != fake.docs[DOC_UUID]["content_updated_at"]
    result = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT))
    assert result["unchanged"] is False and result["updated"]["name"] == "安装说明"
    assert _body(_patch_requests(fake)[-1])[FIELD_EXPECTED_UPDATED_AT] == FIRST_VERSION


@pytest.mark.asyncio
async def test_legacy_backend_without_content_version_sends_no_precondition() -> None:
    fake = FakeStorage(omit_content_version=True)
    await _run(fake, "read", object_uuid=DOC_UUID)
    first = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT))
    assert first["unchanged"] is False
    (patch,) = _patch_requests(fake)
    assert FIELD_EXPECTED_UPDATED_AT not in _body(patch)
    # 没有正文版本时退回 updated_at 做本地比对：他人改动仍会被拦下。
    fake.bump(DOC_UUID)
    assert "KNOWLEDGE_STALE_VERSION" in await _run(fake, "update", object_uuid=DOC_UUID, content="### 再改\n")


@pytest.mark.asyncio
async def test_missing_version_sends_no_precondition() -> None:
    fake = FakeStorage()
    fake.docs[DOC_UUID]["updated_at"] = None
    fake.docs[DOC_UUID]["content_updated_at"] = None
    read_versions().remember(THREAD, DOC_UUID, ReadVersion("", "安装指南", fake.docs[DOC_UUID]["content"]))
    result = json.loads(await _run(fake, "update", object_uuid=DOC_UUID, content=NEW_CONTENT))
    assert result["unchanged"] is False
    (patch,) = _patch_requests(fake)
    assert FIELD_EXPECTED_UPDATED_AT not in _body(patch)


@pytest.mark.asyncio
async def test_same_name_conflict_maps_to_name_conflict() -> None:
    fake = FakeStorage()
    fake.docs["b" * 32] = {**fake.docs[DOC_UUID], "uuid": "b" * 32, "name": "已占用"}
    result = await _run(fake, "rename", object_uuid=DOC_UUID, name="已占用")
    assert "KNOWLEDGE_NAME_CONFLICT" in result and "同名" in result
    assert "KNOWLEDGE_STALE_VERSION" not in result and "secret detail" not in result


def test_conflict_classification() -> None:
    version_data = {"error": UB_ERROR_VERSION_CONFLICT, "details": {}}
    assert classify_failure(HTTP_STATUS_CONFLICT, BIZ_CODE_VERSION_CONFLICT, version_data) == (
        KnowledgeErrorCode.STALE_VERSION
    )
    assert classify_failure(HTTP_STATUS_CONFLICT, HTTP_STATUS_CONFLICT, None) == KnowledgeErrorCode.NAME_CONFLICT
    # 其他 409（如位置已变化、带结构化错误但不是版本冲突）保持通用冲突。
    other = {"error": "OTHER"}
    assert classify_failure(HTTP_STATUS_CONFLICT, HTTP_STATUS_CONFLICT, other) == KnowledgeErrorCode.CONFLICT
    assert classify_failure(HTTP_STATUS_CONFLICT, None, None) == KnowledgeErrorCode.CONFLICT
    # 旧的自造错误码已不再识别。
    legacy = {"error": "KB_DOCUMENT_VERSION_CONFLICT"}
    assert classify_failure(HTTP_STATUS_CONFLICT, HTTP_STATUS_CONFLICT, legacy) == KnowledgeErrorCode.CONFLICT
