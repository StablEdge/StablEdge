/** 原生可输入控件的标签名（`Element.tagName` 为大写）。 */
const EDITABLE_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT"]);
/** 让元素可编辑的 `contenteditable` 属性值；jsdom 不实现 `isContentEditable`，靠属性兜底。 */
const EDITABLE_ATTR_SELECTOR =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

/**
 * 终端被动获得 active（轮询到会话增减、Agent 新建/结束终端）时是否应放弃抢焦点：
 * 焦点正停在终端之外的可编辑元素上，说明用户在别处打字，抢走会打断输入法组字。
 */
export function isForeignEditableFocused(
  activeElement: Element | null,
  terminalContainer: Element | null,
): boolean {
  if (!activeElement) return false;
  if (terminalContainer?.contains(activeElement)) return false;
  if (EDITABLE_TAGS.has(activeElement.tagName)) return true;
  if (activeElement instanceof HTMLElement && activeElement.isContentEditable) return true;
  return activeElement.closest(EDITABLE_ATTR_SELECTOR) !== null;
}
