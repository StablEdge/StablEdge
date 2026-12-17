from __future__ import annotations

from typing import Any

from app.issues_gate.gate_thread import gate_thread_id

from .compat import loopback_client
from .errors import _extract_gateway_error, _raise_with_body
from .routes import (
    _ROUTE_SEARCH,
    _ROUTE_SECRET_ENV_LIST,
    _ROUTE_TERMINAL_KILL,
    _ROUTE_TERMINAL_READ,
    _ROUTE_TERMINAL_WAIT,
    _ROUTE_TERMINAL_WRITE,
)


class ShellMixin:
    async def shell_execute(
        self,
        command: str,
        timeout: int = 60,
        thread_id: str | None = None,
        mode: str = "oneshot",
        shell: str | None = None,
        working_directory: str | None = None,
        live_id: str | None = None,
        secret_env: list[str] | None = None,
        secret_group: list[str] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"command": command, "timeout": timeout, "mode": mode}
        if thread_id:
            payload["thread_id"] = thread_id
        if shell:
            payload["shell"] = shell
        if working_directory:
            payload["working_directory"] = working_directory
        if live_id:
            payload["live_id"] = live_id
        if secret_env:
            payload["secret_env"] = secret_env
        if secret_group:
            # 组名由宿主展开成成员变量（Q-84），这里只传名字。
            payload["secret_group"] = secret_group
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}/secure/shell/execute",
                json=payload,
                timeout=float(timeout + 10),
            )
            _raise_with_body(resp)
            return resp.json()

    async def secret_env_list(self) -> list[dict[str, Any]]:
        """密钥环境变量元数据（名字 / 用途 / 分组 / 是否可用），不含值。

        条目的 ``group`` / ``groupId`` 已按组表标好；响应里的 ``groups`` 与之对应，这里不另返回。

        带判外部任务会话用的 ``thread_id``（Q315）：外部任务会话宿主以 ``ISSUE_SECRET_ENV_DENIED`` 拒绝。
        """
        payload = {"thread_id": gate_thread_id() or None}
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}{_ROUTE_SECRET_ENV_LIST}", json=payload, timeout=15.0)
            _raise_with_body(resp)
            return list(resp.json().get("entries") or [])

    async def terminal_read(self, shell_id: str, *, thread_id: str | None = None) -> dict[str, Any]:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_TERMINAL_READ}",
                json={"shell_id": shell_id, "thread_id": thread_id},
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()

    async def terminal_wait(
        self,
        shell_id: str,
        timeout: int,
        pattern: str | None = None,
        from_cursor: int = 0,
        until: str | None = None,
        thread_id: str | None = None,
        wake_on_failure: bool = False,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "shell_id": shell_id,
            "timeout": timeout,
            "from_cursor": from_cursor,
            "thread_id": thread_id,
        }
        if pattern:
            payload["pattern"] = pattern
        if until:
            payload["until"] = until
        if wake_on_failure:
            # 新输出出现失败迹象时宿主提前返回并带 failure_line（只有后台等待传）。
            payload["wake_on_failure"] = True
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_TERMINAL_WAIT}",
                json=payload,
                timeout=float(timeout + 15),
            )
            _raise_with_body(resp)
            return resp.json()

    async def terminal_write(
        self,
        shell_id: str,
        input_text: str,
        *,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        # thread_id：专注模式下用户把终端交给了哪条对话，宿主按它放行对用户终端的写入。
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_TERMINAL_WRITE}",
                json={"shell_id": shell_id, "input": input_text, "thread_id": thread_id},
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()

    async def terminal_kill(self, shell_id: str, *, thread_id: str | None = None) -> dict[str, Any]:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_TERMINAL_KILL}",
                json={"shell_id": shell_id, "thread_id": thread_id},
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()

    async def search(
        self,
        *,
        query: str,
        path: str,
        mode: str,
        glob: str | None,
        regex: bool,
        case_sensitive: bool,
        context: int,
        limit: int,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "query": query,
            "path": path,
            "mode": mode,
            "glob": glob,
            "regex": regex,
            "case_sensitive": case_sensitive,
            "context": context,
            "limit": limit,
        }
        if thread_id:
            payload["thread_id"] = thread_id
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}{_ROUTE_SEARCH}", json=payload, timeout=30.0)
            if resp.is_error:
                raise RuntimeError(_extract_gateway_error(resp))
            return resp.json()
