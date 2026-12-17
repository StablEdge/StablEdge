from __future__ import annotations

import base64
from typing import Any

from .compat import loopback_client
from .errors import _raise_with_body


class FileMixin:
    async def file_read(self, path: str, encoding: str | None = None, thread_id: str | None = None) -> str:
        result = await self.file_read_range(path, encoding=encoding, thread_id=thread_id)
        return str(result["content"])

    async def file_read_range(
        self,
        path: str,
        encoding: str | None = None,
        thread_id: str | None = None,
        *,
        offset: int = 0,
        limit: int = 0,
        max_bytes: int | None = None,
    ) -> dict[str, Any]:
        payload: dict = {"path": path}
        if encoding:
            payload["encoding"] = encoding
        if thread_id:
            payload["thread_id"] = thread_id
        if offset > 0:
            payload["offset"] = offset
        if limit > 0:
            payload["limit"] = limit
        if max_bytes is not None:
            payload["max_bytes"] = max_bytes
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/file/read", json=payload, timeout=30.0)
            _raise_with_body(resp)
            data = resp.json()
            content = str(data["content"])
            return {
                "content": content,
                "start_line": int(data.get("start_line", offset)),
                "returned_lines": int(data.get("returned_lines", len(content.split("\n")))),
                "truncated": bool(data.get("truncated", False)),
                "next_offset": data.get("next_offset"),
            }

    async def file_write(self, path: str, content: str, thread_id: str | None = None) -> dict | None:
        """Write file. Returns agent_output info dict if the host flags it as an agent output artifact."""
        return await self._file_write({"path": path, "content": content}, thread_id)

    async def file_write_bytes(self, path: str, data: bytes, thread_id: str | None = None) -> dict | None:
        """写原始字节，避免非 UTF-8 内容经文本字段被编码破坏。"""
        encoded = base64.b64encode(data).decode("ascii")
        return await self._file_write({"path": path, "content_base64": encoded}, thread_id)

    async def _file_write(self, payload: dict, thread_id: str | None) -> dict | None:
        if thread_id:
            payload["thread_id"] = thread_id
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/file/write", json=payload, timeout=30.0)
            _raise_with_body(resp)
            return resp.json().get("agent_output")

    async def file_list(self, path: str, recursive: bool = False, thread_id: str | None = None) -> list[dict[str, Any]]:
        result = await self.file_list_bounded(path, recursive=recursive, thread_id=thread_id)
        return list(result["entries"])

    async def file_list_bounded(
        self,
        path: str,
        recursive: bool = False,
        thread_id: str | None = None,
        *,
        max_depth: int | None = None,
        max_entries: int | None = None,
    ) -> dict[str, Any]:
        payload: dict = {"path": path, "recursive": recursive}
        if thread_id:
            payload["thread_id"] = thread_id
        if max_depth is not None:
            payload["max_depth"] = max_depth
        if max_entries is not None:
            payload["max_entries"] = max_entries
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/file/list", json=payload, timeout=30.0)
            _raise_with_body(resp)
            data = resp.json()
            if isinstance(data, list):
                return {
                    "entries": data,
                    "truncated": False,
                    "max_depth": max_depth,
                    "max_entries": max_entries,
                }
            return dict(data)

    async def get_api_key(self, provider: str) -> str:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}/secure/keyring/get",
                json={"provider": provider},
                timeout=10.0,
            )
            _raise_with_body(resp)
            return resp.json()["key"]

    async def list_api_keys(self) -> list[str]:
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/keyring/list", timeout=10.0)
            _raise_with_body(resp)
            return resp.json()["providers"]

    async def capture_screenshot(
        self, thread_id: str | None = None, monitor_index: int | None = None
    ) -> dict[str, Any]:
        payload: dict = {}
        if monitor_index is not None:
            payload["monitor_index"] = monitor_index
        if thread_id:
            payload["thread_id"] = thread_id
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/screenshot", json=payload, timeout=30.0)
            _raise_with_body(resp)
            return resp.json()

    async def path_classify(self, path: str, thread_id: str | None = None) -> dict[str, Any]:
        payload: dict = {"path": path}
        if thread_id:
            payload["thread_id"] = thread_id
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/path/classify", json=payload, timeout=10.0)
            _raise_with_body(resp)
            return resp.json()

    async def path_grant(self, path: str) -> None:
        async with loopback_client() as client:
            resp = await client.post(f"{self.base_url}/secure/path/grant", json={"path": path}, timeout=10.0)
            _raise_with_body(resp)
