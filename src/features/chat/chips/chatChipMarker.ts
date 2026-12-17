/**
 * 对话里「包裹」（chip）的共用约定，纯逻辑、不依赖编辑器或 store：气泡正文和各包裹组件都引它。
 *
 * 气泡正文单击会进入编辑（还没回答时直接撤回本轮），包裹上的点击必须由包裹自己消化：
 * - 所有包裹的根元素都带 {@link CHAT_CHIP_ATTR}（值是包裹种类），气泡正文据此兜底忽略；
 * - 单击只选中（可带悬停卡），双击或选中后按 Enter 才打开，见 `ChatChip`。
 */

/** 包裹根元素上的标记属性。 */
export const CHAT_CHIP_ATTR = "data-chat-chip";
/** 选中态标记属性（测试与样式钩子）。 */
export const CHAT_CHIP_SELECTED_ATTR = "data-selected";
const CHAT_CHIP_SELECTOR = `[${CHAT_CHIP_ATTR}]`;

/**
 * 包裹种类。`plugin` / `mcp` / `mcp-tool` / `cli` 是「/」能力包裹的入口，
 * 由视觉阶段接入（单击悬停卡 + 双击跳能力页，与 `skill` 同一模式）。
 */
export type ChatChipKind =
  | "file"
  | "folder"
  | "image"
  | "video"
  | "skill"
  | "mention"
  | "code-ref"
  | "office-ref"
  | "context-ref"
  | "excerpt"
  | "terminal-ref"
  | "annotation-ref"
  | "html-annotation"
  | "plugin"
  | "mcp"
  | "mcp-tool"
  | "cli"
  // 0.4.5 功力包：「/」召唤的一组能力（`power-pack/ref/packChip`）。
  | "pack"
  // 0.4.6 插件对话包裹：插件声明、用户手势放入（`plugin-chip/pluginChipElement`）。
  | "plugin-chip";

/** 选中态：描一圈选中色（outline 跟着包裹圆角走），语义 token 自带明暗。 */
export const CHAT_CHIP_SELECTED_CLASS =
  "outline outline-2 outline-offset-1 outline-chat-selected-fg";

/** 双击的第二次按下时 `MouseEvent.detail` 的取值。 */
const DOUBLE_PRESS_DETAIL = 2;
export const CHAT_CHIP_OPEN_KEY = "Enter";
export const CHAT_CHIP_DESELECT_KEY = "Escape";

/** 事件是否来自对话包裹（含包裹内的子元素）。 */
export function isChatChipTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : (target as Node | null)?.parentElement;
  return !!element?.closest(CHAT_CHIP_SELECTOR);
}

/** 双击的第二次按下不触发浏览器选词，免得把包裹文字选蓝。 */
export function preventDoublePressSelect(event: {
  detail: number;
  preventDefault: () => void;
}): void {
  if (event.detail >= DOUBLE_PRESS_DETAIL) event.preventDefault();
}
