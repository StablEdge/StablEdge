"""密钥环境变量工具：agent 查看可用密钥、申请用户录入、申请删除。

值由用户在对话卡片里输入，卡片直接写入本机钥匙串；agent 永远拿不到值，只能在
``terminal(action="execute", secret_env=[...])`` 里按名字注入本地与 SSH 远端的 oneshot 命令。
录入与删除都要用户在卡片上确认，网关没有对应的写接口。每台 SSH 主机第一次使用时
由 :mod:`app.tools.secret_env_remote` 弹主机授权卡。命名组（Q-84）的列表格式与预检在
:mod:`app.tools.secret_env_listing`，``secret_group`` 由宿主展开。

``GH_TOKEN`` / ``GITLAB_TOKEN`` 是代码托管账号的预置条目（方案 §13.3）：录入即校验并连接账号，
删除即断开账号；每条对话第一次注入时宿主返回 ``CICD_TOKEN_GRANT_REQUIRED``，由
:func:`run_with_token_grant` 弹授权卡，用户确认后重试一次。
"""

from __future__ import annotations

import json
import logging
import re
import sys
from collections.abc import Awaitable, Callable
from typing import Any, Literal, TypeVar
from uuid import uuid4

from app.agent.services.unattended_policy import current_unattended
from app.config import config
from app.primitives.tools import tool
from app.runtime.context import fs_scope_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools import ack_unsupported, secret_env_remote
from app.tools.ask_user_tool import (
    INPUT_KIND_SECRET_ENV,
    INPUT_KIND_SECRET_ENV_DELETE,
    INPUT_KIND_SECRET_ENV_TOKEN_GRANT,
    SECRET_ENV_DELETED,
    SECRET_ENV_GRANTED,
    SECRET_ENV_SAVED,
    dispatch_and_wait,
)
from app.tools.generated_secret_env_contract import SECRET_ENV_DESCRIPTION_MAX_CHARS, SECRET_ENV_GROUP_MAX
from app.tools.secret_env_listing import expand_names, format_list, group_problem, saved_group_note

logger = logging.getLogger(__name__)

SECRET_ENV_TOOL_NAME = "secret_env"
#: 一次 request 最多录入几个变量 = 每组上限；与宿主共用协议常量（secret-env-v1 的 x-constants）。
SECRET_ENV_REQUEST_MAX = SECRET_ENV_GROUP_MAX
MAX_DESCRIPTION_CHARS = SECRET_ENV_DESCRIPTION_MAX_CHARS
_NAME_RE = re.compile(r"^[A-Z_][A-Z0-9_]{0,63}$")

#: 与宿主 `cicd::constants` 对齐：代码托管令牌变量、首次注入的授权错误码。
TOKEN_ENV_NAMES = ("GH_TOKEN", "GITLAB_TOKEN")
TOKEN_GRANT_REQUIRED = "CICD_TOKEN_GRANT_REQUIRED"

T = TypeVar("T")

#: request 的变量全部已存在且可用、未要求覆盖时，结构化结果里的状态值。
REQUEST_STATUS_ALREADY_AVAILABLE = "already_available"

UNATTENDED_DECLINED = "无人值守模式下无法请用户录入或删除密钥，已跳过。请改用已有的密钥变量，或说明需要用户事后补充。"
TIMEOUT_DECLINED = "用户未在规定时间内处理密钥卡片，视为拒绝。不要反复索取；说明需要哪个密钥后继续其它工作。"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _clean_names(names: list[str] | None) -> list[str]:
    seen: list[str] = []
    for raw in names or []:
        name = str(raw or "").strip()
        if name and name not in seen:
            seen.append(name)
    return seen


def _invalid_names(names: list[str]) -> list[str]:
    return [name for name in names if not _NAME_RE.match(name)]


async def _ask(kind: str, prompt: str, extra: dict[str, Any]) -> str | None:
    question: dict[str, Any] = {
        "id": kind,
        "question": prompt,
        "options": [],
        "allow_multiple": False,
        "input_kind": kind,
        **extra,
    }
    # 卡片写入 / 授权时带上对话：GitLab 主机按 CI/CD 对话所绑仓库，授权记在这条对话上。
    # 没有作用域时不放这个键，不发空串（Q315 后续：空 thread 一律等同没带）。
    thread = (fs_scope_thread_id() or "").strip()
    if thread:
        question["thread_id"] = thread
    answer = await dispatch_and_wait(uuid4().hex, [question])
    return ack_unsupported.card_marker(answer, kind)


async def _list() -> str:
    return format_list(await _proxy().secret_env_list())


def _already_available(names: list[str]) -> str:
    """全部已存在且可用：不弹卡，只回状态（绝不含值）。"""
    return json.dumps(
        {
            "status": REQUEST_STATUS_ALREADY_AVAILABLE,
            "existing": names,
            "card_shown": False,
            "message": (
                f"{', '.join(names)} 已存在且可用，未弹卡。直接在 "
                f"terminal(action='execute', secret_env={names!r}, ...) 里按名字注入即可；"
                "只有用户明确要换新值时才用 overwrite=true 重新申请。"
            ),
        },
        ensure_ascii=False,
    )


def _existing_note(existing: list[str]) -> str:
    return f"（其中已存在：{', '.join(existing)}）" if existing else ""


async def _saved_group(names: list[str]) -> str:
    try:
        return saved_group_note(await _proxy().secret_env_list(), names)
    except Exception:  # noqa: BLE001 -- 已保存成功，取不到分组只少一句提示
        return ""


async def _request(names: list[str], description: str, overwrite: bool = False, group: str = "") -> str:
    if not 1 <= len(names) <= SECRET_ENV_REQUEST_MAX:
        return (
            f"request 需要 1~{SECRET_ENV_REQUEST_MAX} 个变量名"
            "（相关的一组如 ACCESS_KEY_ID + ACCESS_KEY_SECRET、服务器地址 + 账号 + 密码一起申请）。"
        )
    invalid = _invalid_names(names)
    if invalid:
        return f"变量名不合法：{', '.join(invalid)}。须为大写字母、数字、下划线，且不以数字开头。"
    clean_description = description.strip()[:MAX_DESCRIPTION_CHARS]
    if not clean_description:
        return "request 需要 description：说明这个密钥用来做什么（会显示给用户）。"
    clean_group = group.strip()
    if clean_group and set(names) & set(TOKEN_ENV_NAMES):
        return "GH_TOKEN / GITLAB_TOKEN 是代码托管账号令牌，不参与分组；去掉 group 再申请。"
    entries = await _proxy().secret_env_list()
    known = {str(entry.get("name")) for entry in entries}
    usable = {str(entry.get("name")) for entry in entries if entry.get("available")}
    if not overwrite and set(names) <= usable:
        return _already_available(names)
    problem = group_problem(entries, names, clean_group) if clean_group else None
    if problem:
        return problem
    if current_unattended.get():
        return UNATTENDED_DECLINED
    existing = [name for name in names if name in known]
    status = await _ask(
        INPUT_KIND_SECRET_ENV,
        f"请录入 {' / '.join(names)}：{clean_description}",
        {
            "names": names,
            "existing": existing,
            "description": clean_description,
            "group": clean_group,
        },
    )
    if status is None:
        return TIMEOUT_DECLINED + _existing_note(existing)
    if status == ack_unsupported.FRONTEND_UNSUPPORTED:
        return ack_unsupported.reply(card=INPUT_KIND_SECRET_ENV, names=names)
    if status == SECRET_ENV_SAVED and set(names) <= set(TOKEN_ENV_NAMES):
        return (
            f"用户已登记 {', '.join(names)}{_existing_note(existing)}，宿主校验后连接了代码托管账号（值未经过你）。"
            f"命令里用 terminal(action='execute', secret_env={names!r}, ...) 注入；"
            "本对话第一次注入时会请用户确认一次。"
        )
    if status == SECRET_ENV_SAVED:
        return _saved_message(names, existing) + await _saved_group(names)
    return f"用户拒绝录入 {', '.join(names)}{_existing_note(existing)}。不要再次索取，改用其它方式或向用户说明限制。"


def _saved_message(names: list[str], existing: list[str] | None = None) -> str:
    """录入成功后的引用说明：Windows 给 PowerShell / CMD 写法（原文），macOS / Linux 给 bash / zsh。"""
    note = _existing_note(existing or [])
    if sys.platform != "win32":
        refs = "、".join(f'"${name}"' for name in names)
        return (
            f"用户已保存 {', '.join(names)}{note}（值未经过你）。执行命令时传 "
            f"terminal(action='execute', secret_env={names!r}, ...)，命令里用 {refs}（bash / zsh）"
            "引用；SSH 远端按远端 shell 语法引用（sh 用 $NAME，Windows 远端用 PowerShell 写法），"
            "每台主机第一次使用需用户确认；不要把值打印出来。"
        )
    refs = "、".join(f"$env:{name}" for name in names)
    return (
        f"用户已保存 {', '.join(names)}{note}（值未经过你）。执行命令时传 "
        f"terminal(action='execute', secret_env={names!r}, ...)，命令里用 {refs}（PowerShell）"
        "或 %NAME%（CMD）引用；SSH 远端用 $NAME（sh）或 $env:NAME（Windows PowerShell），"
        "每台主机第一次使用需用户确认；不要把值打印出来。"
    )


async def _delete(names: list[str]) -> str:
    if not names:
        return "delete 需要 names。"
    existing = {str(entry.get("name")) for entry in await _proxy().secret_env_list()}
    unknown = [name for name in names if name not in existing]
    if unknown:
        return f"这些变量不存在：{', '.join(unknown)}。先用 secret_env(action='list') 查看。"
    if current_unattended.get():
        return UNATTENDED_DECLINED
    status = await _ask(
        INPUT_KIND_SECRET_ENV_DELETE,
        f"删除密钥变量 {' / '.join(names)}？",
        {"names": names},
    )
    if status is None:
        return TIMEOUT_DECLINED
    if status == ack_unsupported.FRONTEND_UNSUPPORTED:
        return ack_unsupported.reply(card=INPUT_KIND_SECRET_ENV_DELETE, names=names)
    if status == SECRET_ENV_DELETED:
        return f"用户已删除 {', '.join(names)}。"
    return f"用户拒绝删除 {', '.join(names)}，变量保留。"


async def run_with_token_grant(
    call: Callable[[], Awaitable[T]], names: list[str] | None, groups: list[str] | None = None
) -> T | str:
    """执行带 secret_env / secret_group 的命令；宿主要求首次授权（代码托管令牌 / SSH 主机）时弹卡，确认后重试一次。

    返回字符串表示没有执行（无人值守 / 超时 / 用户拒绝），原样回给模型。令牌不入组，主机授权卡列出组成员。
    """
    try:
        return await call()
    except Exception as error:
        text = str(error)
        if secret_env_remote.is_remote_grant_required(text):
            listed = await _proxy().secret_env_list() if groups else []
            shown = expand_names(listed, _clean_names(names), groups)
            return await secret_env_remote.grant_then_retry(call, text, shown, _ask)
        if TOKEN_GRANT_REQUIRED not in text:
            raise
    tokens = [name for name in names or [] if name in TOKEN_ENV_NAMES]
    if current_unattended.get():
        return f"{TOKEN_GRANT_REQUIRED}：无人值守模式下无法请用户授权注入 {', '.join(tokens)}，命令未执行。"
    status = await _ask(
        INPUT_KIND_SECRET_ENV_TOKEN_GRANT,
        f"允许本对话的命令使用代码托管令牌 {' / '.join(tokens)}？",
        {"names": tokens},
    )
    if status is None:
        return TIMEOUT_DECLINED
    if status == ack_unsupported.FRONTEND_UNSUPPORTED:
        return ack_unsupported.reply(card=INPUT_KIND_SECRET_ENV_TOKEN_GRANT, names=tokens)
    if status != SECRET_ENV_GRANTED:
        return f"用户拒绝在本对话注入 {', '.join(tokens)}，命令未执行。不要绕过，改用其它方式或向用户说明。"
    return await call()


@tool(SECRET_ENV_TOOL_NAME)
async def secret_env(
    action: Literal["list", "request", "delete"],
    names: list[str] | None = None,
    description: str = "",
    overwrite: bool = False,
    group: str = "",
) -> str:
    """Handle tasks that need secrets (API keys, AccessKey pairs, etc.); secret values never pass through you.

    - ``list``: see saved secret variable names, their purpose and whether they are usable (only the current
      company/account's secrets are shown). Always call ``list`` before ``request`` to check existing variables.
    - ``request``: ask the user to enter 1-6 variables (request a related set together, such as an AccessKey pair,
      or server address + account + password) and name the set with ``group``. You choose the variable names (uppercase + underscores, e.g. ``OPENAI_API_KEY``)
      and state the purpose in ``description``; values the user enters on the card go straight into the local keychain.
      If every requested variable already exists and is usable, no card is shown and the result says so: inject them
      directly. Pass ``overwrite=true`` only when the user wants to replace existing values; the result marks which
      requested variables already existed. A group holds at most 6 variables; one that would overflow is refused.
    - ``delete``: ask the user to confirm deleting variables.

    Usage: ``terminal(action="execute", command="...", secret_env=["OPENAI_API_KEY"])``;
    reference it in the command as ``$env:OPENAI_API_KEY`` (PowerShell) or ``%OPENAI_API_KEY%`` (CMD);
    values in the output are replaced with ``***OPENAI_API_KEY***``. Local and SSH remote oneshot are supported, not persistent;
    remote commands use ``$OPENAI_API_KEY`` (sh) / ``$env:OPENAI_API_KEY`` (Windows PowerShell). Each host needs user
    confirmation on first use, and only variables on that host's allowlist are sent (on ``SECRET_ENV_REMOTE_NOT_ALLOWED``,
    ask the user to add them in Settings). Inject a whole group with ``secret_group=["<group name>"]``.
    ``GH_TOKEN`` / ``GITLAB_TOKEN`` map to code hosting accounts: registering one with request connects the account, and injection picks the account by the repository remote.

    Args:
        action: "list" / "request" / "delete".
        names: variable names for request / delete.
        description: required for request; the purpose of the secret (shown to the user).
        overwrite: request only; ask for new values even if all variables already exist. Default false.
        group: request only; suggested group name (at most 64 characters), editable by the user on the card.
    """
    clean = _clean_names(names)
    try:
        if action == "list":
            return await _list()
        if action == "request":
            return await _request(clean, description, overwrite, group)
        if action == "delete":
            return await _delete(clean)
    except Exception as error:  # noqa: BLE001 -- 网关错误以文本回给模型
        logger.warning("secret_env %s failed: %s", action, error)
        return f"[error] {error}"
    return f"不支持的 action：{action}"


#: 工具说明里的 Windows 引用写法 → macOS / Linux（bash / zsh）。Windows 上原文不动。
_WINDOWS_REF_DOC = (
    "reference it in the command as ``$env:OPENAI_API_KEY`` (PowerShell) or ``%OPENAI_API_KEY%`` (CMD);"
)
_POSIX_REF_DOC = 'reference it in the command as ``"$OPENAI_API_KEY"`` (bash / zsh);'

#: Windows 原文（测试用来核对替换锚点仍然存在）。
_SECRET_ENV_DESCRIPTION_WINDOWS = secret_env.description


def _posix_description(description: str) -> str:
    return description.replace(_WINDOWS_REF_DOC, _POSIX_REF_DOC)


if sys.platform != "win32":
    secret_env.description = _posix_description(_SECRET_ENV_DESCRIPTION_WINDOWS)


ALL_SECRET_ENV_TOOLS = [secret_env]
