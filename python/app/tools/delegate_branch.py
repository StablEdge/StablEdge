"""主 Agent 的分支工作流：``branch_create / branch_list / branch_merge / branch_delete / integration_apply``。

都转给宿主的 ``/secure/sandbox/branch/*``、``/secure/sandbox/apply``（方案 §2.4.2、§2.4.5）。宿主返回的组合约束
错误码（``branch_exists``、``unknown_branch``……）原样交给主 Agent；返回里附上下一步该做什么。

另含两件派发链路上的小事：沙箱 run 没传 branch 时自动建 ``task-<摘要>`` 分支；``direct`` 与只读子代理在宿主的
运行占用表里登记 / 注销（§2.4.7），让用户切换分支前的二次确认能看到它们。
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

from app.agent.services.unattended_policy import META_UNATTENDED
from app.config import config
from app.security_proxy import RustSecurityProxy
from app.tools import delegate_constants as dc
from app.tools.delegate_admin import subagent_error
from app.tools.delegate_host_errors import gateway_message, known_error_json
from app.tools.delegate_limits import shadow_rules

logger = logging.getLogger(__name__)

ERR_BRANCH_REQUIRED = "branch_required"
ERR_APPLY_UNATTENDED = "apply_unattended"
ERR_BRANCH_FAILED = "branch_failed"
# 与宿主 sandbox::shadow_flow::ERROR_NOT_A_GIT_REPO 一致：非 git 项目不能 commit=true。
ERR_NOT_A_GIT_REPO = "not_a_git_repo"
NOT_A_GIT_REPO_MESSAGE = "项目不是 git 仓库（影子仓库），没有提交这一步：去掉 commit=true 只应用改动。"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _failed(error: Exception) -> str:
    if known := known_error_json(error):
        return known
    logger.info("Sandbox branch call failed: %s", type(error).__name__)
    return subagent_error(ERR_BRANCH_FAILED, gateway_message(error))


def _with_repo_groups(data: dict[str, Any]) -> dict[str, Any]:
    """分支分布在多个仓库时按仓库分组（``repos``：每项是仓库根 ``base_root`` 与其分支短名），主 Agent 据此知道哪条集成分支属于哪里。"""
    branches = [b for b in data.get("branches") or [] if isinstance(b, dict)]
    groups: dict[str, dict[str, Any]] = {}
    for item in branches:
        group = groups.setdefault(
            str(item.get("repo_key") or ""), {"base_root": str(item.get("base_root") or ""), "branches": []}
        )
        group["branches"].append(str(item.get("name") or ""))
    if len(groups) > 1:
        return {**data, "repos": list(groups.values())}
    return data


def _ok(action: str, data: dict[str, Any], hint: str = "") -> str:
    payload: dict[str, Any] = {"ok": True, "action": action, **data}
    if hint:
        payload["next"] = hint
    return json.dumps(payload, ensure_ascii=False)


def issue_branch_id(issue_id: str) -> str:
    """任务 id 去掉横线后的前 N 位十六进制；不像任务 id 时返回空串。"""
    compact = issue_id.strip().replace("-", "").lower()[: dc.ISSUE_BRANCH_ID_CHARS]
    if len(compact) < dc.ISSUE_BRANCH_ID_CHARS or any(c not in "0123456789abcdef" for c in compact):
        return ""
    return compact


def auto_branch_name(worker_id: str, issue_id: str = "") -> str:
    """自动分支名：为任务派发时 ``issue-<任务 id 前缀>-<摘要>``，否则 ``task-<摘要>``。"""
    digest = hashlib.sha256(worker_id.encode()).hexdigest()[: dc.SUBAGENT_AUTO_BRANCH_DIGEST_CHARS]
    if prefix := issue_branch_id(issue_id):
        return f"{dc.ISSUE_BRANCH_PREFIX}{prefix}-{digest}"
    return f"{dc.SUBAGENT_AUTO_BRANCH_PREFIX}{digest}"


async def ensure_task_branch(
    parent_thread_id: str, worker_id: str, repo: str = "", issue_id: str = ""
) -> str | dict[str, Any]:
    """沙箱 run 没传 branch：在 ``repo``（空 = 宿主推断）里建自动分支（见 :func:`auto_branch_name`），
    返回宿主的建分支结果；失败时返回错误 JSON。"""
    try:
        return await _proxy().sandbox_branch_create(
            thread_id=parent_thread_id,
            branch=auto_branch_name(worker_id, issue_id),
            base=None,
            include_uncommitted=False,
            excludes=shadow_rules(),
            repo=repo or None,
        )
    except Exception as error:
        return _failed(error)


async def discard_branch(parent_thread_id: str, branch: str) -> None:
    """自动建的分支没用上（分不到槽位）：删掉，免得留一个空分支。失败只记日志。"""
    try:
        await _proxy().sandbox_branch_delete(thread_id=parent_thread_id, branch=branch)
    except Exception as error:
        logger.info("Discard auto branch failed: %s", type(error).__name__)


def _shadow_note(snapshot: dict[str, Any]) -> str:
    skipped = snapshot.get("skipped_large") or []
    note = (
        f"项目不是 git 仓库：已把当前文件拍进影子仓库（{snapshot.get('files', 0)} 个文件，"
        f"耗时 {snapshot.get('elapsed_ms', 0)} ms），分支从快照切出。依赖与产物目录不在沙箱里，子代理需要时先安装。"
    )
    if skipped:
        note += f"超过大小上限、没进快照的文件：{'、'.join(map(str, skipped))}。"
    return note


def _create_hint(data: dict[str, Any]) -> str:
    name = str(data.get("name") or "")
    if isinstance(snapshot := data.get("shadow"), dict):
        return f'{_shadow_note(snapshot)}用 run(name=…, branch="{name}", task=…) 派可写子代理到这个分支。'
    if data.get("base_dirty"):
        return (
            f"主工作区有未提交的改动（{len(data.get('dirty_files') or [])} 个文件）不在分支 {name} 里；"
            "子代理需要它们时 branch_delete 后用 include_uncommitted=true 重建。"
        )
    return f'用 run(name=…, branch="{name}", task=…) 派可写子代理到这个分支。'


def _merge_hint(data: dict[str, Any]) -> str:
    if data.get("status") == "conflict":
        files = "、".join(data.get("conflict_files") or [])
        return (
            f"合并已中止、集成分支回到合并前。冲突文件：{files}。派一个可写子代理到 "
            f'branch="{dc.SUBAGENT_INTEGRATION_BRANCH}" 解决冲突（宿主会重新发起这次合并、把冲突标记留给它），'
            "解决后再合并下一个分支。"
        )
    return "继续 branch_merge 其它分支；全部合完后 integration_apply 把改动应用到工作区。"


_APPLY_HINTS = {
    "applied": "改动已写进工作区、未提交，进入「本对话改动」（可整批撤销）。告诉用户审阅后自己提交。",
    "conflict": f'把执行根目录的新提交合进集成分支时冲突：派可写子代理到 branch="{dc.SUBAGENT_INTEGRATION_BRANCH}" 解决后再 integration_apply。',
    "workspace_conflict": "用户自己未提交的改动与要应用的文件重叠，什么都没写。把重叠文件告诉用户，等用户提交或撤销自己的改动后再应用。",
    "base_branch_changed": "执行根目录已切到别的分支，没有应用。告诉用户：可以「应用到当前分支」（target_branch_override=true）或先切回原分支。",
    "base_root_missing": "建分支时的目录已经不在了，集成分支保留。请用户在集成分支卡片上选一个目录应用。",
}
_APPLY_SHADOW_HINT = (
    "改动已写进项目目录，进入「本对话改动」（可整批撤销）。项目不是 git 仓库，没有提交这一步；"
    "告诉用户在「本对话改动」里审阅。"
)


async def handle(action: str, parent_thread_id: str, args: dict[str, Any], meta: dict[str, Any]) -> str:
    """执行一个分支动作，返回给主 Agent 的 JSON。"""
    branch = str(args.get("branch") or "").strip()
    repo = str(args.get("repo") or "").strip() or None
    proxy = _proxy()
    try:
        if action == dc.SUBAGENT_ACTION_BRANCH_LIST:
            return _ok(action, _with_repo_groups(await proxy.sandbox_branch_list(thread_id=parent_thread_id)))
        if action == dc.SUBAGENT_ACTION_INTEGRATION_APPLY:
            if meta.get(META_UNATTENDED):
                return subagent_error(
                    ERR_APPLY_UNATTENDED,
                    "无人值守时不应用到工作区：做到集成分支为止，等用户回来在卡片上点「应用到工作区」",
                )
            data = await proxy.sandbox_apply(
                thread_id=parent_thread_id,
                commit=bool(args.get("commit")),
                target_branch_override=bool(args.get("target_branch_override")),
                repo=repo,
            )
            status = str(data.get("status") or "")
            if status == "applied" and data.get("shadow"):
                return _ok(action, data, _APPLY_SHADOW_HINT)
            return _ok(action, data, _APPLY_HINTS.get(status, ""))
        if not branch:
            return subagent_error(ERR_BRANCH_REQUIRED, f"{action} 必须提供 branch")
        if action == dc.SUBAGENT_ACTION_BRANCH_CREATE:
            data = await proxy.sandbox_branch_create(
                thread_id=parent_thread_id,
                branch=branch,
                base=str(args.get("base") or "").strip() or None,
                include_uncommitted=bool(args.get("include_uncommitted")),
                excludes=shadow_rules(),
                repo=repo,
            )
            return _ok(action, data, _create_hint(data))
        if action == dc.SUBAGENT_ACTION_BRANCH_MERGE:
            data = await proxy.sandbox_branch_merge(
                thread_id=parent_thread_id, branch=branch, strategy=str(args.get("strategy") or "")
            )
            return _ok(action, data, _merge_hint(data))
        data = await proxy.sandbox_branch_delete(thread_id=parent_thread_id, branch=branch, repo=repo)
        return _ok(action, data)
    except Exception as error:
        return _failed(error)


async def commit_blocked(parent_thread_id: str) -> str | None:
    """``integration_apply(commit=true)`` 弹审批卡之前的预检：本对话的集成分支在影子仓库里时直接返回错误 JSON，
    免得用户批准后才被宿主拒绝。查不到（网关失败、还没有分支）时返回 ``None``，照常走审批。"""
    try:
        data = await _proxy().sandbox_branch_list(thread_id=parent_thread_id)
    except Exception as error:
        logger.info("Commit precheck skipped: %s", type(error).__name__)
        return None
    branches = data.get("branches") if isinstance(data, dict) else None
    if isinstance(branches, list) and any(isinstance(b, dict) and b.get("shadow") for b in branches):
        return subagent_error(ERR_NOT_A_GIT_REPO, NOT_A_GIT_REPO_MESSAGE)
    return None


async def register_activity(worker_id: str, parent_thread_id: str) -> bool:
    """``direct`` / 只读子代理开跑：登记到宿主的运行占用表。失败不影响派发。"""
    try:
        await _proxy().subagent_activity_register(worker_id=worker_id, thread_id=parent_thread_id)
        return True
    except Exception as error:
        logger.info("Subagent activity register failed: %s", type(error).__name__)
        return False


async def unregister_activity(worker_id: str) -> None:
    try:
        await _proxy().subagent_activity_unregister(worker_id=worker_id)
    except Exception as error:
        logger.info("Subagent activity unregister failed: %s", type(error).__name__)
