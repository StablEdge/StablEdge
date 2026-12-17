/**
 * 插件窗口壳页里的 `chat.chip_drag`（0.4.6 插件包裹拖到主窗口，拖拽契约 §5）。
 *
 * 在本窗口的 surface router 上登记处理器，交 {@link ChipDragShellController}：start / end 经窗口中继
 * 交主窗口，move 由宿主读系统光标（`plugin_chip_drag_poll`），取消 / 松手（release）走 `plugin_chip_drag_signal`。
 * 身份不从这里传，宿主按调用方窗口会话填。
 */
import { pollPluginChipDrag, signalPluginChipDrag } from "../../../platform/pluginChipDrag";
import { registerPluginSurfaceMethodHandler } from "../../plugin-workspace/surface";
import { ChipDragShellController, type ChipDragShellDeps } from "../chipDrag/chipDragController";
import { chipDragPreview } from "../chipDrag/chipDragPreviewStore";
import { PLUGIN_CHIP_DRAG_METHOD, WINDOW_BLUR_EVENT } from "../chipDrag/constants";
import { relayPluginWindowMethod } from "./relayShellClient";

function liveDeps(instanceId: string): ChipDragShellDeps {
  return {
    relay: (params) => relayPluginWindowMethod(instanceId, PLUGIN_CHIP_DRAG_METHOD, params),
    poll: pollPluginChipDrag,
    signal: signalPluginChipDrag,
    schedule: (task, delayMs) => {
      const timer = window.setTimeout(task, delayMs);
      return () => window.clearTimeout(timer);
    },
    preview: chipDragPreview,
  };
}

/** `instanceId` 是本窗口的插件实例。返回注销函数（顺带取消进行中的拖拽）。 */
export function installShellChipDragRelay(
  instanceId: string,
  deps: ChipDragShellDeps = liveDeps(instanceId),
): () => void {
  const controller = new ChipDragShellController(instanceId, deps);
  const offHandler = registerPluginSurfaceMethodHandler(PLUGIN_CHIP_DRAG_METHOD, ({ envelope }) =>
    controller.handle(envelope.params),
  );
  const onBlur = () => {
    // 焦点移进本窗口的插件 iframe 也会触发外层 blur；等焦点落定再判。
    deps.schedule(() => {
      if (!document.hasFocus()) controller.onBlur();
    }, 0);
  };
  window.addEventListener(WINDOW_BLUR_EVENT, onBlur);
  return () => {
    window.removeEventListener(WINDOW_BLUR_EVENT, onBlur);
    offHandler();
    controller.dispose();
  };
}
