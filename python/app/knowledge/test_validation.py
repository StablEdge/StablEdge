from __future__ import annotations

import pytest

from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, LIBRARY_UUID, FakeStorage
from app.knowledge.service import run_action
from app.knowledge.validation import require_body


def _reserved_message(content: str) -> str:
    with pytest.raises(KnowledgeError) as caught:
        require_body(content)
    assert caught.value.code is KnowledgeErrorCode.HEADING_RESERVED
    return caught.value.public_message()


def test_atx_heading_error_quotes_original_line() -> None:
    message = _reserved_message("### ok\n\n   ## 缩进的二级标题\n")
    assert "第 3 行「## 缩进的二级标题」" in message


def test_setext_heading_error_quotes_title_and_underline() -> None:
    message = _reserved_message("伪装一级标题\n===\n\n伪装二级标题\n---\n\n正文")
    assert "第 1～2 行「伪装一级标题 / ===」" in message
    assert "第 4～5 行「伪装二级标题 / ---」" in message
    assert "# 伪装一级标题" not in message


def test_fenced_hash_lines_are_not_reported() -> None:
    assert require_body("### 示例\n\n```bash\n# 注释\n## 注释\n```\n").startswith("### 示例")


@pytest.mark.asyncio
async def test_read_rejects_both_object_and_library() -> None:
    fake = FakeStorage()
    with installed_lease(agent_backend_url="https://dab.test", token="t", backend_url=BACKEND_URL):
        async with fake.client() as http:
            result = await run_action(
                "read",
                {"object_uuid": DOC_UUID, "library_uuid": LIBRARY_UUID},
                "thread-kb",
                client=StorageClient(http),
            )
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result
    assert "只能给一个" in result
    assert fake.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("section_args", [{"section": "步骤"}, {"section_index": 0}])
async def test_library_read_rejects_section_args(section_args: dict[str, object]) -> None:
    fake = FakeStorage()
    with installed_lease(agent_backend_url="https://dab.test", token="t", backend_url=BACKEND_URL):
        async with fake.client() as http:
            result = await run_action(
                "read", {"library_uuid": LIBRARY_UUID, **section_args}, "thread-kb", client=StorageClient(http)
            )
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result
    assert "整库通读不支持" in result
    assert fake.requests == []
