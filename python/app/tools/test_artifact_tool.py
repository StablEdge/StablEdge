from __future__ import annotations

import logging
from typing import Any

import httpx
import pytest

from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools import artifact_tool
from app.tools.artifact_constants import (
    ARTIFACT_CODE_PATH_IS_DIRECTORY,
    ARTIFACT_CODE_PATH_NEEDS_APPROVAL,
    ARTIFACT_CODE_PATH_NOT_FOUND,
    ARTIFACT_CODE_RECORD_FAILED,
    ARTIFACT_DIR_CANDIDATE_LIMIT,
    ARTIFACT_RECORD_ROUTE,
)
from app.tools.artifact_contracts import ArtifactRecord, ArtifactRecordRequest
from app.tools.artifact_tool import artifact_report
from app.tools.file_ops import append_agent_output, drain_agent_outputs


def _record(request: ArtifactRecordRequest, target) -> ArtifactRecord:
    return ArtifactRecord(
        **request.model_dump(),
        id="artifact-1",
        file_name=target.name,
        stored_path=str(target),
        file_size=4,
        mime_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
        created_at=1_753_171_200,
    )


@pytest.mark.asyncio
async def test_artifact_report_queues_existing_file(tmp_path, monkeypatch) -> None:
    target = tmp_path / "report.pptx"
    target.write_bytes(b"pptx")

    async def resolve_existing(path: str, thread_id: str | None) -> tuple[str, str]:
        return str(target), "allow"

    monkeypatch.setattr(
        artifact_tool,
        "_resolve_path",
        resolve_existing,
    )
    captured: list[ArtifactRecordRequest] = []

    class Proxy:
        async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
            captured.append(request)
            return _record(request, target)

    monkeypatch.setattr(artifact_tool, "_proxy", lambda: Proxy())
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id="turn-1",
        stream_id="stream-1",
    )
    tool_token = artifact_tool.current_tool_call_id.set("call-1")
    drain_agent_outputs()
    try:
        result = await artifact_report.ainvoke(
            {
                "path": str(target),
                "title": "最终演示文稿",
                "description": "本轮生成的 PPT 文件",
                "source": "generated",
                "primary": True,
            }
        )
    finally:
        artifact_tool.current_tool_call_id.reset(tool_token)
        reset_agent_request_context(tokens)

    outputs = drain_agent_outputs()
    assert "产出物已登记" in result
    assert captured[0].idempotency_key == "stream-1:call-1"
    assert outputs == [
        {
            "idempotency_key": "stream-1:call-1",
            "thread_id": "thread-1",
            "turn_id": "turn-1",
            "stream_id": "stream-1",
            "tool_call_id": "call-1",
            "id": "artifact-1",
            "workspace_uuid": None,
            "file_name": "report.pptx",
            "stored_path": str(target),
            "file_size": 4,
            "mime_type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "created_at": 1_753_171_200,
            "title": "最终演示文稿",
            "description": "本轮生成的 PPT 文件",
            "source": "generated",
            "primary": True,
        }
    ]


@pytest.mark.asyncio
async def test_artifact_report_rejects_missing_file(tmp_path, monkeypatch) -> None:
    missing = tmp_path / "missing.docx"

    async def resolve_missing(path: str, thread_id: str | None) -> tuple[str, str]:
        return str(missing), "allow"

    monkeypatch.setattr(
        artifact_tool,
        "_resolve_path",
        resolve_missing,
    )

    class Proxy:
        async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
            raise FileNotFoundError(request.path)

    monkeypatch.setattr(artifact_tool, "_proxy", lambda: Proxy())
    drain_agent_outputs()

    result = await artifact_report.ainvoke({"path": str(missing)})

    assert result.startswith("Error:")
    assert drain_agent_outputs() == []


@pytest.mark.asyncio
async def test_artifact_report_denied_skill_resource_points_to_copy_file(monkeypatch) -> None:
    async def resolve_denied(path: str, thread_id: str | None) -> tuple[str, str]:
        return path, "deny"

    monkeypatch.setattr(artifact_tool, "_resolve_path", resolve_denied)
    drain_agent_outputs()

    result = await artifact_report.ainvoke({"path": "D:/product/skills/dashi-ppt/assets/skill/theme-style-grid.png"})

    assert "skill(action='copy_file')" in result
    assert drain_agent_outputs() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [RuntimeError("host down"), "Error: SQL write failed"])
async def test_artifact_report_host_failure_never_queues(tmp_path, monkeypatch, failure: object) -> None:
    target = tmp_path / "report.docx"
    target.write_bytes(b"docx")

    async def resolve_existing(path: str, thread_id: str | None) -> tuple[str, str]:
        return str(target), "allow"

    class Proxy:
        async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord | object:
            if isinstance(failure, Exception):
                raise failure
            return failure

    monkeypatch.setattr(artifact_tool, "_resolve_path", resolve_existing)
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: Proxy())
    drain_agent_outputs()

    result = await artifact_report.ainvoke({"path": str(target)})

    assert result.startswith("Error:")
    assert drain_agent_outputs() == []


@pytest.mark.asyncio
async def test_artifact_report_no_context_keys_do_not_collide(tmp_path, monkeypatch) -> None:
    target = tmp_path / "report.pdf"
    target.write_bytes(b"%PDF")
    requests: list[ArtifactRecordRequest] = []

    async def resolve_existing(path: str, thread_id: str | None) -> tuple[str, str]:
        return str(target), "allow"

    class Proxy:
        async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
            requests.append(request)
            return _record(request, target)

    monkeypatch.setattr(artifact_tool, "_resolve_path", resolve_existing)
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: Proxy())
    drain_agent_outputs()

    await artifact_report.ainvoke({"path": str(target)})
    await artifact_report.ainvoke({"path": str(target)})

    assert requests[0].idempotency_key.startswith("no-context:")
    assert requests[0].idempotency_key != requests[1].idempotency_key
    drain_agent_outputs()


_HOST_URL = "http://127.0.0.1:1"


def _status_error(status: int, body: dict[str, Any]) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", f"{_HOST_URL}{ARTIFACT_RECORD_ROUTE}")
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError(f"{status}", request=request, response=response)


def _allow(target: str):
    async def resolve(path: str, thread_id: str | None) -> tuple[str, str]:
        return target, "allow"

    return resolve


class _FailingProxy:
    def __init__(self, error: BaseException, listing: dict[str, Any] | BaseException | None = None) -> None:
        self.error = error
        self.listing = listing
        self.list_calls: list[dict[str, Any]] = []

    async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
        raise self.error

    async def file_list_bounded(self, path: str, **kwargs: Any) -> dict[str, Any]:
        self.list_calls.append({"path": path, **kwargs})
        if isinstance(self.listing, BaseException):
            raise self.listing
        return self.listing or {"entries": [], "truncated": False}


@pytest.mark.asyncio
async def test_artifact_report_directory_lists_bounded_candidates(tmp_path, monkeypatch) -> None:
    folder = tmp_path / "视频输出"
    entries = [{"path": f"clip-{index:02d}.mp4", "is_dir": False, "size": 1} for index in range(30)]
    entries.insert(0, {"path": "nested", "is_dir": True, "size": 0})
    proxy = _FailingProxy(
        _status_error(422, {"code": ARTIFACT_CODE_PATH_IS_DIRECTORY, "message": "x", "retryable": False}),
        {"entries": entries, "truncated": True},
    )
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(str(folder)))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)
    drain_agent_outputs()

    result = await artifact_report.ainvoke({"path": str(folder)})

    assert result.startswith(f"Error: {ARTIFACT_CODE_PATH_IS_DIRECTORY}:")
    assert "这是目录，请登记其中的具体文件" in result
    assert "nested" not in result
    listed = [name for name in (f"clip-{index:02d}.mp4" for index in range(30)) if name in result]
    assert len(listed) == ARTIFACT_DIR_CANDIDATE_LIMIT
    assert proxy.list_calls == [
        {"path": str(folder), "recursive": False, "thread_id": None, "max_entries": ARTIFACT_DIR_CANDIDATE_LIMIT}
    ]
    assert "更多条目" in result
    assert drain_agent_outputs() == []


@pytest.mark.asyncio
async def test_artifact_report_directory_hint_survives_listing_failure(tmp_path, monkeypatch) -> None:
    proxy = _FailingProxy(
        _status_error(422, {"code": ARTIFACT_CODE_PATH_IS_DIRECTORY, "message": "x", "retryable": False}),
        RuntimeError("list denied"),
    )
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(str(tmp_path)))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)

    result = await artifact_report.ainvoke({"path": str(tmp_path)})

    assert "这是目录" in result
    assert "未能列出目录内容" in result


@pytest.mark.asyncio
async def test_artifact_report_missing_path_has_explicit_hint(tmp_path, monkeypatch) -> None:
    missing = tmp_path / "render.mp4"
    proxy = _FailingProxy(
        _status_error(404, {"code": ARTIFACT_CODE_PATH_NOT_FOUND, "message": "gone", "retryable": False})
    )
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(str(missing)))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)

    result = await artifact_report.ainvoke({"path": str(missing)})

    assert result.startswith(f"Error: {ARTIFACT_CODE_PATH_NOT_FOUND}:")
    assert "文件不存在" in result
    assert str(missing) in result
    assert proxy.list_calls == []


@pytest.mark.asyncio
async def test_artifact_report_ask_decision_explains_without_calling_host(monkeypatch) -> None:
    async def resolve_ask(path: str, thread_id: str | None) -> tuple[str, str]:
        return path, "ask"

    class Proxy:
        async def artifact_record(self, request: ArtifactRecordRequest) -> ArtifactRecord:
            raise AssertionError("ask 路径不应提交给宿主")

    monkeypatch.setattr(artifact_tool, "_resolve_path", resolve_ask)
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: Proxy())
    drain_agent_outputs()

    result = await artifact_report.ainvoke({"path": "/Volumes/External/demo.mp4"})

    assert result.startswith(f"Error: {ARTIFACT_CODE_PATH_NEEDS_APPROVAL}:")
    assert "工作区之外" in result
    assert "复制或另存到当前工作区" in result
    assert drain_agent_outputs() == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body", "code", "message", "retryable"),
    [
        (
            400,
            {
                "code": "AGENT_OUTPUT_VALIDATION_FAILED",
                "message": "参数校验失败: source 不在允许枚举中",
                "retryable": False,
            },
            "AGENT_OUTPUT_VALIDATION_FAILED",
            "source 不在允许枚举中",
            "false",
        ),
        (
            422,
            {"code": "AGENT_OUTPUT_IO_FAILED", "message": "文件操作失败: Permission denied", "retryable": True},
            "AGENT_OUTPUT_IO_FAILED",
            "Permission denied",
            "true",
        ),
        (
            403,
            {"success": False, "error": {"type": "PathTraversal", "message": "outside allowed directories"}},
            "PathTraversal",
            "outside allowed directories",
            "false",
        ),
    ],
)
async def test_artifact_report_passes_host_code_and_message(
    tmp_path, monkeypatch, status: int, body: dict[str, Any], code: str, message: str, retryable: str
) -> None:
    target = tmp_path / "clip.mp4"
    proxy = _FailingProxy(_status_error(status, body))
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(str(target)))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)

    result = await artifact_report.ainvoke({"path": str(target)})

    assert result.startswith(f"Error: {code}:")
    assert message in result
    assert f"retryable={retryable}" in result


@pytest.mark.asyncio
async def test_artifact_report_non_http_failure_uses_fallback_code(tmp_path, monkeypatch) -> None:
    proxy = _FailingProxy(RuntimeError("host down"))
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(str(tmp_path / "a.pdf")))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)

    result = await artifact_report.ainvoke({"path": str(tmp_path / "a.pdf")})

    assert result.startswith(f"Error: {ARTIFACT_CODE_RECORD_FAILED}:")
    assert "RuntimeError: host down" in result


@pytest.mark.asyncio
async def test_artifact_report_failure_log_has_code_and_redacted_path(monkeypatch, caplog) -> None:
    secret_path = "/Users/alice/客户项目/发布会/演示.mp4"
    proxy = _FailingProxy(
        _status_error(
            400,
            {
                "code": "AGENT_OUTPUT_VALIDATION_FAILED",
                "message": f"参数校验失败: Path '{secret_path}' is outside allowed directories",
                "retryable": False,
            },
        )
    )
    monkeypatch.setattr(artifact_tool, "_resolve_path", _allow(secret_path))
    monkeypatch.setattr(artifact_tool, "_proxy", lambda: proxy)
    caplog.set_level(logging.WARNING, logger=artifact_tool.logger.name)

    result = await artifact_report.ainvoke({"path": secret_path})

    assert secret_path in result
    records = [record for record in caplog.records if record.name == artifact_tool.logger.name]
    assert len(records) == 1
    record = records[0]
    rendered = record.getMessage()
    assert "AGENT_OUTPUT_VALIDATION_FAILED" in rendered
    assert "outside allowed directories" in rendered
    assert "[REDACTED_PATH]" in rendered
    assert "alice" not in rendered
    assert "客户项目" not in rendered
    assert record.code == "AGENT_OUTPUT_VALIDATION_FAILED"
    assert record.path_digest.startswith("sha256:")
    assert "alice" not in str(record.__dict__.get("path_digest"))
    assert record.path_suffix == ".mp4"


def test_agent_output_queue_filters_standard_records_by_stream() -> None:
    drain_agent_outputs()
    append_agent_output({"id": "a", "stream_id": "stream-a"})
    append_agent_output({"id": "b", "stream_id": "stream-b"})

    assert drain_agent_outputs("stream-a") == [{"id": "a", "stream_id": "stream-a"}]
    assert drain_agent_outputs("stream-b") == [{"id": "b", "stream_id": "stream-b"}]
