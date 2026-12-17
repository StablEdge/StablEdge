from __future__ import annotations

from typing import Any

from .compat import loopback_client
from .errors import _raise_with_body
from .routes import (
    _ROUTE_OFFICE_VERSION_LIST,
    _ROUTE_OFFICE_VERSION_RECORD,
    _ROUTE_OFFICE_VERSION_RESTORE,
)


class OfficeMixin:
    async def office_pptx_inspect(self, path: str, thread_id: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"path": path}
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json("/secure/office/pptx/inspect", payload, 30.0)

    async def office_pptx_apply(
        self,
        path: str,
        change_set: dict[str, Any],
        thread_id: str | None = None,
        action_name: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"path": path, "data_url": None, "change_set": change_set}
        if thread_id:
            payload["thread_id"] = thread_id
        if action_name:
            payload["action_name"] = action_name
        return await self._post_json("/secure/office/pptx/save", payload, 60.0)

    async def office_pptx_create(
        self,
        path: str,
        title: str | None = None,
        thread_id: str | None = None,
        action_name: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"path": path, "title": title}
        if thread_id:
            payload["thread_id"] = thread_id
        if action_name:
            payload["action_name"] = action_name
        return await self._post_json("/secure/office/pptx/create", payload, 60.0)

    async def office_docx_inspect(self, path: str, thread_id: str | None = None) -> dict[str, Any]:
        from app.office_docx.constants import ROUTE_DOCX_INSPECT

        payload: dict[str, Any] = {"path": path, "data_url": None}
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json(ROUTE_DOCX_INSPECT, payload, 30.0)

    async def office_docx_apply(
        self,
        path: str,
        change_set: dict[str, Any],
        thread_id: str | None = None,
        action_name: str | None = None,
        approval: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        from app.office_docx.constants import ROUTE_DOCX_SAVE

        payload: dict[str, Any] = {"path": path, "data_url": None, "change_set": change_set}
        if thread_id:
            payload["thread_id"] = thread_id
        if action_name:
            payload["action_name"] = action_name
        if approval:
            # 审批身份只用来定位宿主票据；票据是否已被用户批准由宿主核销时判定。
            payload["approval"] = approval
        return await self._post_json(ROUTE_DOCX_SAVE, payload, 60.0)

    async def office_docx_register_approval(
        self,
        *,
        approval_id: str,
        approval_thread_id: str,
        path: str,
        change_set: dict[str, Any],
        thread_id: str | None,
    ) -> dict[str, Any]:
        from app.office_docx.constants import ROUTE_DOCX_APPROVAL

        payload: dict[str, Any] = {
            "approval_id": approval_id,
            "approval_thread_id": approval_thread_id,
            "path": path,
            "change_set": change_set,
        }
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json(ROUTE_DOCX_APPROVAL, payload, 30.0)

    async def office_docx_create(
        self,
        path: str,
        title: str | None = None,
        thread_id: str | None = None,
        action_name: str | None = None,
    ) -> dict[str, Any]:
        from app.office_docx.constants import ROUTE_DOCX_CREATE

        payload: dict[str, Any] = {"path": path, "title": title}
        if thread_id:
            payload["thread_id"] = thread_id
        if action_name:
            payload["action_name"] = action_name
        return await self._post_json(ROUTE_DOCX_CREATE, payload, 60.0)

    async def office_xlsx_inspect(self, path: str, thread_id: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"path": path, "data_url": None}
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json("/secure/office/xlsx/inspect", payload, 30.0)

    async def office_xlsx_read_range(
        self,
        path: str,
        range_a1: str,
        sheet: str | None = None,
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        from app.office_xlsx.range_constants import ROUTE_XLSX_READ_RANGE, XLSX_READ_RANGE_TIMEOUT_SECONDS

        payload: dict[str, Any] = {"path": path, "range": range_a1}
        if sheet:
            payload["sheet"] = sheet
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json(ROUTE_XLSX_READ_RANGE, payload, XLSX_READ_RANGE_TIMEOUT_SECONDS)

    async def office_xlsx_read_summary(self, path: str, thread_id: str | None = None) -> dict[str, Any]:
        """read_content 读 xlsx：临时会话只取结构 + 每表前若干格（不整本解析，大表也快）。"""
        from app.office_xlsx.range_constants import ROUTE_XLSX_READ_SUMMARY, XLSX_READ_SUMMARY_TIMEOUT_SECONDS

        payload: dict[str, Any] = {"path": path}
        if thread_id:
            payload["thread_id"] = thread_id
        return await self._post_json(ROUTE_XLSX_READ_SUMMARY, payload, XLSX_READ_SUMMARY_TIMEOUT_SECONDS)

    async def office_xlsx_apply(
        self,
        path: str,
        change_set: dict[str, Any],
        thread_id: str | None = None,
        action_name: str | None = None,
    ) -> dict[str, Any]:
        from app.office_xlsx.constants import ROUTE_XLSX_SAVE, XLSX_SAVE_TIMEOUT_SECONDS

        payload: dict[str, Any] = {"path": path, "data_url": None, "change_set": change_set}
        if thread_id:
            payload["thread_id"] = thread_id
        if action_name:
            payload["action_name"] = action_name
        return await self._post_json(ROUTE_XLSX_SAVE, payload, XLSX_SAVE_TIMEOUT_SECONDS)

    async def office_xlsx_capabilities(self) -> dict[str, Any]:
        """worker 的 xlsx 写入能力位 `{path_save, ops}`（附录 A.8），只读。"""
        from app.office_xlsx.constants import ROUTE_XLSX_CAPS, XLSX_CAPS_TIMEOUT_SECONDS

        return await self._post_json(ROUTE_XLSX_CAPS, {}, XLSX_CAPS_TIMEOUT_SECONDS)

    async def office_version_record(
        self, *, path: str, thread_id: str, tool_name: str, action_name: str
    ) -> dict[str, Any] | None:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_OFFICE_VERSION_RECORD}",
                json={
                    "path": path,
                    "thread_id": thread_id,
                    "turn_id": None,
                    "tool_call_id": None,
                    "tool_name": tool_name,
                    "action_name": action_name,
                    "before_hash": None,
                },
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()

    async def office_version_list(self, path: str, thread_id: str) -> list[dict[str, Any]]:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_OFFICE_VERSION_LIST}",
                json={"path": path, "thread_id": thread_id},
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()

    async def office_version_restore(self, path: str, thread_id: str, version_id: str) -> dict[str, Any]:
        async with loopback_client() as client:
            resp = await client.post(
                f"{self.base_url}{_ROUTE_OFFICE_VERSION_RESTORE}",
                json={"path": path, "thread_id": thread_id, "version_id": version_id},
                timeout=30.0,
            )
            _raise_with_body(resp)
            return resp.json()
