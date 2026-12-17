/**
 * 焦点交接：退出文字编辑后把焦点还给翻页根节点；内嵌阅读器（如 PDF iframe）
 * 打开或鼠标移入时把键盘交给它，但绝不从正在打字的地方抢焦点。
 */
import { DOC_PAGING_FOCUS_ROOT_ATTR, FRAME_VIEWER_SELECTOR } from "./constants";
import { isTextEntryElement, noControlFocused } from "./pagingKeys";

/** 展开到翻页根节点（需可聚焦，如 tabIndex=0）上的标记属性。 */
export const docPagingFocusRootProps = { [DOC_PAGING_FOCUS_ROOT_ATTR]: "" } as const;

/** 从可编辑元素退出：先失焦（触发提交），再把焦点交给最近的翻页根节点。 */
export function leaveEditingToPagingRoot(el: HTMLElement): void {
  const root = el.closest<HTMLElement>(`[${DOC_PAGING_FOCUS_ROOT_ATTR}]`);
  el.blur();
  root?.focus({ preventScroll: true });
}

/** 打开文档时能否把焦点给它：当前焦点不在任何文字输入里（对话框、重命名框等）。 */
export function canTakeFocusOnOpen(active: Element | null): boolean {
  return !isTextEntryElement(active);
}

/** 鼠标移入时能否把焦点给它：当时没有任何控件持有焦点。 */
export function canTakeFocusOnHover(active: Element | null): boolean {
  return noControlFocused(active);
}

/**
 * 把键盘交给内嵌文档 iframe。同源时再聚焦里面的 embed，让浏览器内置阅读器直接收方向键；
 * 跨源或文档还没就绪时只聚焦 iframe 本身。
 */
export function focusDocumentFrame(frame: HTMLIFrameElement | null): void {
  if (!frame) return;
  frame.focus({ preventScroll: true });
  try {
    frame.contentWindow?.focus();
    const viewer = frame.contentDocument?.querySelector<HTMLElement>(FRAME_VIEWER_SELECTOR);
    viewer?.focus({ preventScroll: true });
  } catch {
    // 跨源访问被拒：保持 iframe 本身的焦点即可。
  }
}
