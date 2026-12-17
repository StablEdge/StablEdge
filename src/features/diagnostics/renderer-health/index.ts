/**
 * 渲染健康诊断：工作区窗口前端心跳（内存、长任务、每路流事件数），宿主据此判定渲染卡死。
 */
import { sendRendererHeartbeat } from "../../../api/diagnostics";
import { WINDOW_LABEL } from "../../../generated/ipc_constants";
import { currentWindowLabel, hasTauriWindow } from "../../../platform/windowIdentity";
import { showHighHeapReminder } from "./highHeapReminder";
import { installRendererHeartbeat } from "./rendererHeartbeat";

export { RENDERER_HEARTBEAT_INTERVAL_MS } from "./rendererHeartbeat";

/** 只在工作区窗口（`main` / `workspace-*`）装心跳；插件窗口、单测、浏览器预览不装。 */
export function installWorkspaceRendererHeartbeat(): void {
  if (!hasTauriWindow()) return;
  const label = currentWindowLabel();
  if (label !== WINDOW_LABEL.MAIN && !label.startsWith(WINDOW_LABEL.WORKSPACE_PREFIX)) return;
  installRendererHeartbeat(sendRendererHeartbeat, (heap) => showHighHeapReminder(heap));
}
