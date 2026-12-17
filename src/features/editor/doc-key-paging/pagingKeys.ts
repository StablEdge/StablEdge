/**
 * 键盘翻页的纯判定：按键 → 翻页动作、目标控件是否自己要这个键、翻页后的页码、
 * 这一下该不该由某个预览区处理（焦点优先，鼠标悬停只在没有控件持有焦点时算）。
 */
import {
  EDITABLE_SELECTOR,
  IME_PROCESS_KEY_CODE,
  KEY_OWNING_ROLE_SELECTOR,
  KEY_OWNING_TAGS,
  OPEN_MODAL_SELECTOR,
  PAGE_STEP,
  PAGING_KEY,
  SPACE_ACTIVATED_SELECTOR,
  STEP_BY_KEY,
  TEXTBOX_ROLE_SELECTOR,
  type PageStep,
} from "./constants";

type KeyInfo = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">;

/** 按键对应的翻页动作；带 Ctrl / Alt / ⌘ 的组合留给全局快捷键，Shift 只认 Shift+空格。 */
export function pageStepForKey(event: KeyInfo): PageStep | null {
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  if (event.shiftKey) return event.key === PAGING_KEY.SPACE ? PAGE_STEP.PREV : null;
  return STEP_BY_KEY[event.key] ?? null;
}

export function isComposingKey(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE;
}

/** 元素是否正在接收文字输入（输入框、文本域、下拉、可编辑区域、textbox 角色）。 */
export function isTextEntryElement(el: Element | null): boolean {
  if (!el) return false;
  if (KEY_OWNING_TAGS.has(el.tagName)) return true;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.closest(EDITABLE_SELECTOR) !== null || el.closest(TEXTBOX_ROLE_SELECTOR) !== null;
}

/** 按键目标是否自己要用这个键：文字输入、复合控件里的方向键、按钮上的空格。 */
export function targetOwnsKey(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof Element)) return false;
  if (isTextEntryElement(target)) return true;
  if (target.closest(KEY_OWNING_ROLE_SELECTOR)) return true;
  return key === PAGING_KEY.SPACE && target.closest(SPACE_ACTIVATED_SELECTOR) !== null;
}

/** 当前没有任何控件持有焦点（焦点在 body 上或为空）。 */
export function noControlFocused(active: Element | null): boolean {
  return active === null || active === document.body || active === document.documentElement;
}

/** 有不包含该容器的模态框开着：悬停翻页不越过它。 */
export function blockedByModal(container: Element): boolean {
  return Array.from(document.querySelectorAll(OPEN_MODAL_SELECTOR)).some(
    (modal) => !modal.contains(container),
  );
}

export interface PagingScope {
  container: HTMLElement | null;
  hovered: boolean;
}

/** 这次 keydown 该由这个预览区翻页时返回动作，否则返回 null。 */
export function pagingStepFor(event: KeyboardEvent, scope: PagingScope): PageStep | null {
  const { container } = scope;
  if (!container || event.defaultPrevented || isComposingKey(event)) return null;
  const step = pageStepForKey(event);
  if (!step) return null;
  const active = document.activeElement;
  if (active && !noControlFocused(active) && container.contains(active)) {
    return targetOwnsKey(event.target, event.key) ? null : step;
  }
  if (scope.hovered && noControlFocused(active) && !blockedByModal(container)) return step;
  return null;
}

/** 翻页后的页码（夹在 [0, count-1]）；没有页时返回 -1。 */
export function resolvePageIndex(step: PageStep, current: number, count: number): number {
  if (count <= 0) return -1;
  const last = count - 1;
  if (step === PAGE_STEP.FIRST) return 0;
  if (step === PAGE_STEP.LAST) return last;
  const target = current + (step === PAGE_STEP.NEXT ? 1 : -1);
  return Math.min(last, Math.max(0, target));
}
