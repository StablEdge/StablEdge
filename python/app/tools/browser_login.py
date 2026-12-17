"""browser 工具的 ``login`` 动作：用保管箱里 agent 自有账号填写当前页面的登录表单。

宿主按 ``status`` 交回结果（取值真源 ``src-tauri/src/ipc/constants/browser_login_status.rs``，经
codegen 生成到 ``app.ipc.generated_constants``）：

- ``needs_credentials``：没有该站点（或指定 ``username``）的 agent 账号 → 让模型用
  ``ask_user(input_kind="credential")`` 向用户索取，密码不经过模型；
- ``needs_account_choice``：该站点有多个 agent 账号且没指定 ``username`` → 宿主没有填表，
  把 ``candidates``（只有用户名）交给模型，带其中一个再调 login，拿不准就问用户；
- ``filled`` / ``submitted``：透传宿主的 ``message``。

处理函数由 browser_tool 传入 proxy 与浏览器 scope，自身不取全局状态。
"""

from __future__ import annotations

import json
from typing import Any

from app.ipc.generated_constants import (
    BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE,
    BROWSER_LOGIN_STATUS_NEEDS_CREDENTIALS,
)
from app.security_proxy import RustSecurityProxy
from app.tools.browser_constants import BROWSER_FAILURE_PREFIX
from app.tools.browser_user_write import tab_kwargs


def _username_kwargs(username: str | None) -> dict[str, str]:
    """只在模型指定了账号时把 ``username`` 送给宿主（宿主只去首尾空白、区分大小写）。"""
    name = (username or "").strip()
    return {"username": name} if name else {}


def _candidates(result: dict[str, Any]) -> list[str]:
    raw = result.get("candidates")
    if not isinstance(raw, list):
        return []
    return [str(name) for name in raw if isinstance(name, str) and name]


def _needs_credentials_hint(domain: str, result: dict[str, Any]) -> str:
    missing = result.get("message") or f"保管箱中没有 {domain} 的 agent 账号"
    return (
        f'{missing}。请用 ask_user 并设置 input_kind="credential"、'
        f'domain="{domain}" 向用户索取账号密码（用户填写后直接进入保管箱），然后再次调用 login。'
    )


def _account_choice_hint(domain: str, result: dict[str, Any]) -> str:
    candidates = _candidates(result)
    listed = json.dumps(candidates, ensure_ascii=False)
    return (
        f"保管箱中有 {domain} 的多个 agent 账号，尚未填写表单。candidates: {listed}\n"
        f'请从 candidates 里选一个，用 login(domain="{domain}", username=...) 再调用一次；'
        "不清楚该用哪个账号时，先用 ask_user 问用户。"
    )


async def login(
    proxy: RustSecurityProxy,
    thread_id: str,
    domain: str,
    submit: bool = True,
    tab_id: str | None = None,
    username: str | None = None,
) -> str:
    try:
        result = await proxy.browser_tool_login(
            thread_id=thread_id,
            domain=domain,
            submit=submit,
            **tab_kwargs(tab_id),
            **_username_kwargs(username),
        )
    except Exception as e:
        return f"{BROWSER_FAILURE_PREFIX}登录失败: {e}"
    status = result.get("status", "")
    if status == BROWSER_LOGIN_STATUS_NEEDS_CREDENTIALS:
        return _needs_credentials_hint(domain, result)
    if status == BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE:
        return _account_choice_hint(domain, result)
    return result.get("message") or f"已提交 {domain} 的登录表单"
