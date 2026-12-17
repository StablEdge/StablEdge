"""CI/CD 工具：查看并操作当前项目在 GitHub Actions / GitLab CI 上的运行。

全部经宿主 ``/secure/cicd`` 执行：宿主按对话绑定的本地项目对齐远端、平台与账号（「设置 ›
代码托管账号」里的个人令牌），令牌不经过 agent；日志片段已脱敏。运行 / 重跑 / 取消 / 下载
在执行前由审批层请用户确认；``wait`` 把等待挂到后台，运行结束后送达。
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Literal

from app.config import config as app_config
from app.primitives.config import RunnableConfig
from app.primitives.tools import tool
from app.runtime.context import current_stream_id, current_thread_id, current_tool_call_id, fs_scope_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools import cicd_background
from app.tools.cicd_constants import (
    CICD_ACTIONS,
    CICD_TOOL_NAME,
    CICD_WAIT_ACTION,
    CICD_WAIT_DEFAULT_SECONDS,
)
from app.tools.delegate_background_launch import stream_key

logger = logging.getLogger(__name__)

#: 各 action 必填的参数。
_REQUIRED: dict[str, tuple[str, ...]] = {
    "detail": ("run_id",),
    "logs": ("run_id", "job_id"),
    "preflight": ("workflow_id",),
    "run": ("workflow_id",),
    "rerun": ("run_id",),
    "cancel": ("run_id",),
    "download": ("run_id", "artifact_id"),
    CICD_WAIT_ACTION: ("run_id",),
}
#: 宿主字段名 → 工具参数名。``run_id`` 是 LangChain 运行时注入的保留名，工具参数叫 ``ci_run_id``。
_ARG_NAMES = {"run_id": "ci_run_id"}


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(app_config.rust_security_url)


def build_params(
    action: str,
    *,
    run_id: str = "",
    job_id: str = "",
    workflow_id: str = "",
    artifact_id: str = "",
    branch: str = "",
    inputs: dict[str, Any] | None = None,
    acknowledged: bool = False,
) -> tuple[dict[str, Any], str]:
    """组装宿主请求参数；返回 ``(params, error)``，``error`` 非空时不发请求。"""
    if action not in CICD_ACTIONS:
        return {}, f"不支持的 action：{action}"
    values = {
        "run_id": run_id.strip(),
        "job_id": job_id.strip(),
        "workflow_id": workflow_id.strip(),
        "artifact_id": artifact_id.strip(),
    }
    missing = [name for name in _REQUIRED.get(action, ()) if not values[name]]
    if missing:
        return {}, f"{action} 需要参数：{', '.join(_ARG_NAMES.get(name, name) for name in missing)}"
    params: dict[str, Any] = {name: value for name, value in values.items() if value}
    if branch.strip() and action in {"runs", "preflight", "run"}:
        params["branch"] = branch.strip()
    if action == "run":
        params["inputs"] = {str(k): _input_text(v) for k, v in (inputs or {}).items()}
        params["acknowledged"] = bool(acknowledged)
    return params, ""


def _input_text(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


async def _wait(run_id: str, timeout: int, action_name: str, meta: dict[str, Any]) -> str:
    thread = fs_scope_thread_id() or current_thread_id.get() or ""
    parent_thread_id = current_thread_id.get() or ""

    async def _fetch(target: str) -> dict[str, Any]:
        return await _proxy().cicd(thread_id=thread, action="detail", params={"run_id": target})

    return await cicd_background.start(
        _fetch,
        run_id=run_id,
        timeout=timeout,
        title=action_name or f"等待 CI 运行 {run_id}",
        worker_id=current_tool_call_id.get() or f"cicd-{uuid.uuid4().hex}",
        parent_thread_id=parent_thread_id,
        stream_id=stream_key(current_stream_id.get(), parent_thread_id),
        meta=meta,
    )


@tool(CICD_TOOL_NAME)
async def cicd(
    action: Literal[
        "status", "workflows", "runs", "detail", "logs", "preflight", "run", "rerun", "cancel", "download", "wait"
    ],
    action_name: str = "",
    ci_run_id: str = "",
    job_id: str = "",
    workflow_id: str = "",
    artifact_id: str = "",
    branch: str = "",
    inputs: dict[str, Any] | None = None,
    acknowledged: bool = False,
    timeout: int = CICD_WAIT_DEFAULT_SECONDS,
    config: RunnableConfig = None,  # type: ignore[assignment]
) -> str:
    """View and operate the current project's cloud CI/CD (GitHub Actions / GitLab CI); platform and account match the project remote automatically.

    Read-only:
    - ``status``: project match (platform, account, write access), local HEAD and unpushed commit count, runs on HEAD. Use it first.
    - ``workflows``: local CI configs (id, manually runnable, parameters, static-check issues, locally modified).
    - ``runs``: recent runs (``branch`` optional). ``detail``: a run's jobs, steps and artifacts (needs ``ci_run_id``).
    - ``logs``: log tail of a failed job plus ``file:line`` locations mapped to local files (needs ``ci_run_id`` + ``job_id``).
    - ``preflight``: local checks before a manual run (needs ``workflow_id``; ``branch`` optional).
    Needs user approval (``action_name`` required):
    - ``run``: manual run (needs ``workflow_id``; ``branch`` defaults to the current branch; ``inputs`` are parameters). Run ``preflight`` first:
      explain warn items to the user, then pass ``acknowledged=true``; block items cannot run. The cloud runs the version already pushed to the remote.
    - ``rerun``: rerun failed jobs; ``cancel``: cancel a run (needs ``ci_run_id``).
    - ``download``: download artifacts to the local Downloads folder and extract them; returns the local path (needs ``ci_run_id`` + ``artifact_id``).
    Background:
    - ``wait``: wait in the background for a run to finish (needs ``ci_run_id``; ``timeout`` in seconds, max 3600); the result is delivered automatically. Do not poll detail.

    Write operations per chat are capped; with a read-only token you can only view.

    Args:
        action: one of the actions listed above.
        action_name: short label shown to the user, in the user's language, up to 15 Chinese characters or
            10 English words; required for run / rerun / cancel / download.
        ci_run_id: platform run ID (the ``id`` from status / runs).
        job_id: job ID (``jobs[].id`` from detail); for logs.
        workflow_id: local CI config id (the ``id`` from workflows); for preflight / run.
        artifact_id: artifact ID (``artifacts[].id`` from detail); for download.
        branch: branch for runs / preflight / run; run defaults to the current branch.
        inputs: manual trigger parameters for run (name → value; booleans as true / false).
        acknowledged: for run, confirms you explained the preflight warn items to the user.
        timeout: max wait in seconds for wait (max 3600).

    Returns:
        Compact JSON text from the host; wait returns a background registration receipt (or the result directly if the run already finished);
        on failure returns ``[error] <error code>: <message>`` (e.g. ``CICD_READ_ONLY``, ``CICD_AGENT_LIMIT_REACHED``).
    """
    params, error = build_params(
        action,
        run_id=ci_run_id,
        job_id=job_id,
        workflow_id=workflow_id,
        artifact_id=artifact_id,
        branch=branch,
        inputs=inputs,
        acknowledged=acknowledged,
    )
    if error:
        return error
    try:
        if action == CICD_WAIT_ACTION:
            meta = (config or {}).get("metadata") or {}
            return await _wait(params["run_id"], timeout, action_name, meta)
        thread = fs_scope_thread_id() or current_thread_id.get() or ""
        result = await _proxy().cicd(thread_id=thread, action=action, params=params)
    except Exception as e:  # noqa: BLE001 -- 网关错误以文本回给模型
        logger.warning("cicd %s failed: %s", action, e)
        return f"[error] {e}"
    return json.dumps(result, ensure_ascii=False)


ALL_CICD_TOOLS = [cicd]
