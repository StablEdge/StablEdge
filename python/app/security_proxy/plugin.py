from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.plugins.pack_constants import PLUGIN_PACK_ROUTE, PLUGIN_PACK_TIMEOUT_SECONDS
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION

from .routes import _ROUTE_PLUGIN_ACTIVATION_CHECK, _ROUTE_PLUGIN_WORKER_INVOKE, _ROUTE_PLUGIN_WORKSPACE_ACTION

if TYPE_CHECKING:
    from app.plugins.pack_contracts import PluginPackRequest, PluginPackResult


#: 普通 workspace action（list/open/get_context/attach…）的 HTTP 超时。
PLUGIN_WORKSPACE_ACTION_TIMEOUT_SECONDS = 10.0
#: `invoke_action` 的 HTTP 超时。Host 在投递后要等插件 `context.publish` 抬高
#: version（生效窗口见 `routes/plugin_workspace.rs` 的 `ACTION_APPLY_WINDOW`，当前 8s），
#: Sidecar 超时必须**大于**该窗口并留出余量，否则 Host 还在等、Sidecar 已按超时报错，
#: 模型拿不到 Host 的专用错误码。
PLUGIN_WORKSPACE_INVOKE_TIMEOUT_SECONDS = 20.0
#: `capture_view` 的 HTTP 超时。Host 等附件写好最多 10s（`routes/plugin_workspace/capture_view.rs`
#: 轮询 400 × 25ms），超时返回 504。Sidecar 必须等得更久，否则两边同时到点，模型一会儿拿到
#: Host 的 504、一会儿拿到 Sidecar 自己的超时。
PLUGIN_WORKSPACE_CAPTURE_TIMEOUT_SECONDS = 15.0


class PluginMixin:
    async def plugin_workspace_action(
        self,
        payload: dict[str, Any],
        *,
        timeout: float = PLUGIN_WORKSPACE_ACTION_TIMEOUT_SECONDS,
    ) -> dict[str, Any]:
        data = await self._post_json(_ROUTE_PLUGIN_WORKSPACE_ACTION, payload, timeout)
        return dict(data) if isinstance(data, dict) else {}

    async def plugin_worker_invoke(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = await self._post_json(_ROUTE_PLUGIN_WORKER_INVOKE, payload, 125.0)
        return dict(data) if isinstance(data, dict) else {}

    async def plugin_activation_check(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Q314 弹「接入本对话」卡片前的只读判定；不写任何接入状态。"""
        data = await self._post_json(_ROUTE_PLUGIN_ACTIVATION_CHECK, payload, 10.0)
        return dict(data) if isinstance(data, dict) else {}

    async def plugin_pack(self, request: PluginPackRequest) -> PluginPackResult:
        from app.plugins.pack_contracts import PluginPackResult

        data = await self._post_json(PLUGIN_PACK_ROUTE, request.model_dump(mode="json"), PLUGIN_PACK_TIMEOUT_SECONDS)
        return PluginPackResult.model_validate(data)

    async def plugin_workspace_get_context(self, binding: dict[str, Any]) -> dict[str, Any]:
        return await self.plugin_workspace_action({"action": "get_context", **binding})

    async def plugin_workspace_invoke_action(
        self, binding: dict[str, Any], event: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self.plugin_workspace_action(
            {"action": "invoke_action", **binding, "event": event, "payload": payload},
            timeout=PLUGIN_WORKSPACE_INVOKE_TIMEOUT_SECONDS,
        )

    async def plugin_workspace_capture_view(self, binding: dict[str, Any], provider_id: str) -> dict[str, Any]:
        return await self.plugin_workspace_action(
            {
                "action": "capture_view",
                **binding,
                "thread_id": binding.get("thread_id"),
                "provider_id": provider_id,
            },
            timeout=PLUGIN_WORKSPACE_CAPTURE_TIMEOUT_SECONDS,
        )

    async def plugin_workspace_attach_blob(self, binding: dict[str, Any], path: str) -> dict[str, Any]:
        """把宿主磁盘上的图片存进插件私有 blob 区，返回可写进 Markdown 的相对地址。"""
        return await self.plugin_workspace_action(
            {
                "action": "attach_blob",
                **binding,
                "thread_id": binding.get("thread_id"),
                "path": path,
            }
        )

    async def plugin_workspace_worker_errors(
        self, identity: dict[str, Any], limit: int | None = None
    ) -> dict[str, Any]:
        """只读：绑定插件最近失败的 Worker 调用。``identity`` 界面绑定带齐四字段，activation 只带 plugin_id。"""
        payload: dict[str, Any] = {"action": PLUGIN_WORKSPACE_WORKER_ERRORS_ACTION, **identity}
        if limit is not None:
            payload["limit"] = limit
        return await self.plugin_workspace_action(payload)

    async def plugin_workspace_attach_files(self, binding: dict[str, Any], paths: list[str]) -> dict[str, Any]:
        """按目标 Workspace 的 drops 声明把宿主文件摆渡成插件 blob。"""
        return await self.plugin_workspace_action(
            {
                "action": "attach_files",
                **binding,
                "thread_id": binding.get("thread_id"),
                "paths": paths,
            }
        )
