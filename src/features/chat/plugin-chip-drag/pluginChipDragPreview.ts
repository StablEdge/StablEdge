/**
 * 跟随指针的包裹预览：主窗口最上层的一层容器，里面是 `createPluginChipElement(decl)` 画的
 * 宿主样式包裹（插件不能自己往主窗口里画）和一行操作提示。容器不接指针，不影响落点命中。
 */
import { tChat } from "../../../i18n/t";
import {
  PLUGIN_CHIP_DRAG_PREVIEW_ATTR,
  PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_X_PX,
  PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_Y_PX,
  PLUGIN_CHIP_DRAG_PREVIEW_Z_INDEX,
} from "./constants";
import { createPluginChipElement, type PluginChatChipDecl } from "./pluginChipPort";

const CONTAINER_CLASS = "pointer-events-none fixed left-0 top-0 flex flex-col items-start gap-1";
const HINT_CLASS =
  "rounded-chat-tag bg-surface-overlay px-1.5 py-0.5 text-micro text-fg-muted shadow-chat-pop";
const HINT_KEY = "pluginChipDrag.hint";
const HIDDEN = "hidden";
const VISIBLE = "visible";

export interface PluginChipDragPreview {
  /** 声明到手后画包裹；之前只记坐标不显示。 */
  show: (decl: PluginChatChipDecl) => void;
  /** null = 指针不在主窗口内，先藏起来。 */
  moveTo: (point: { x: number; y: number } | null) => void;
  remove: () => void;
}

export function createPluginChipDragPreview(): PluginChipDragPreview {
  const container = document.createElement("div");
  container.setAttribute(PLUGIN_CHIP_DRAG_PREVIEW_ATTR, "");
  container.setAttribute("aria-hidden", "true");
  container.className = CONTAINER_CLASS;
  container.style.zIndex = String(PLUGIN_CHIP_DRAG_PREVIEW_Z_INDEX);
  // 不用 hidden 属性：它会被 `flex` 工具类的 display 盖掉。
  container.style.visibility = HIDDEN;
  let drawn = false;
  let point: { x: number; y: number } | null = null;

  const sync = () => {
    container.style.visibility = drawn && point ? VISIBLE : HIDDEN;
    if (!point) return;
    const x = point.x + PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_X_PX;
    const y = point.y + PLUGIN_CHIP_DRAG_PREVIEW_OFFSET_Y_PX;
    container.style.transform = `translate(${x}px, ${y}px)`;
  };

  return {
    show(decl) {
      const hint = document.createElement("span");
      hint.className = HINT_CLASS;
      hint.textContent = tChat(HINT_KEY);
      container.replaceChildren(createPluginChipElement(decl), hint);
      if (!container.isConnected) document.body.append(container);
      drawn = true;
      sync();
    },
    moveTo(next) {
      point = next;
      sync();
    },
    remove() {
      container.remove();
    },
  };
}
