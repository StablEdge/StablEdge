from __future__ import annotations

import pytest

from app.api import git_constants as gc
from app.api import git_routes
from app.api.git_routes import CommitMessageRequest, ConventionExcerpt, build_user_content
from app.credentials.testing import installed_lease
from app.llm import cloud_http


class _FakeResponse:
    def __init__(self, status_code: int, content: str) -> None:
        self.status_code = status_code
        self._content = content

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


class _FakeAsyncClient:
    captured: dict | None = None
    status_code = 200
    content = "feat(auth): 登录页接入验证码"

    def __init__(self, *args, **kwargs) -> None:
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args) -> None:
        return None

    async def post(self, url, *, json, headers):
        self.__class__.captured = {"url": url, "json": json, "headers": headers}
        return _FakeResponse(self.status_code, self.content)


def _request(**overrides) -> CommitMessageRequest:
    base = {
        "kind": gc.KIND_COMMIT,
        "model_key": "focused-model",
        "ui_locale": "zh-CN",
        "diff": "+++ b/a.ts\n+const a = 1;\n",
        "names_only": [".env"],
        "recent_subjects": ["feat(chat): 新增分屏"],
    }
    base.update(overrides)
    return CommitMessageRequest(**base)


@pytest.fixture
def fake_client(monkeypatch):
    _FakeAsyncClient.status_code = 200
    _FakeAsyncClient.content = "feat(auth): 登录页接入验证码"
    _FakeAsyncClient.captured = None
    monkeypatch.setattr(cloud_http.httpx, "AsyncClient", _FakeAsyncClient)
    return _FakeAsyncClient


@pytest.mark.asyncio
async def test_commit_message_uses_given_model(fake_client):
    with installed_lease(agent_backend_url="http://dab", token="token"):
        result = await git_routes.suggest_commit_message(_request())
    assert result.success is True
    assert result.data.message == "feat(auth): 登录页接入验证码"
    captured = fake_client.captured
    assert captured["json"]["model_key"] == "focused-model"
    assert captured["json"]["params"]["max_tokens"] == gc.COMMIT_MAX_TOKENS
    user = captured["json"]["messages"][1]["content"]
    assert "+const a = 1;" in user
    assert ".env" in user
    assert "feat(chat): 新增分屏" in user
    assert captured["json"]["context_meta"]["request_role"] == gc.REQUEST_ROLE


@pytest.mark.asyncio
async def test_empty_material_is_rejected_without_calling_model(fake_client):
    req = _request(diff="", names_only=[], recent_subjects=[])
    result = await git_routes.suggest_commit_message(req)
    assert result.success is False
    assert fake_client.captured is None


@pytest.mark.asyncio
async def test_upstream_failure_returns_error(fake_client):
    fake_client.status_code = 502
    with installed_lease(agent_backend_url="http://dab", token="token"):
        result = await git_routes.suggest_commit_message(_request())
    assert result.success is False
    assert "502" in result.error


@pytest.mark.asyncio
async def test_merge_request_kind_uses_its_prompt_and_strips_fence(fake_client):
    fake_client.content = "```markdown\n## 改动\n- 新增 x\n```"
    req = _request(kind=gc.KIND_MERGE_REQUEST, diff=" x.txt | 1 +", commits=["feat: add x"])
    with installed_lease(agent_backend_url="http://dab", token="token"):
        result = await git_routes.suggest_commit_message(req)
    assert result.success is True
    assert result.data.message == "## 改动\n- 新增 x"
    captured = fake_client.captured
    assert captured["json"]["params"]["max_tokens"] == gc.MERGE_REQUEST_MAX_TOKENS
    assert "合并请求" in captured["json"]["messages"][0]["content"]
    assert "feat: add x" in captured["json"]["messages"][1]["content"]


def test_long_diff_is_truncated():
    content = build_user_content(
        _request(
            diff="x" * (gc.DIFF_MAX_CHARS + 10),
            truncated=True,
            conventions=[ConventionExcerpt(source="AGENTS.md", text="提交格式 feat(scope)")],
        )
    )
    assert gc.TRUNCATED_MARKER in content
    assert gc.SECTION_TRUNCATED in content
    assert "### AGENTS.md" in content
    assert content.index(gc.SECTION_CONVENTIONS) < content.index(gc.SECTION_DIFF)
