/**
 * Office 编辑器的键盘落脚点。
 *
 * 保存前要让正在编辑的输入失焦提交，焦点会掉到页面上；查找条、菜单关闭后也一样。焦点不在
 * 编辑器里，挂在编辑器根节点上的快捷键（Ctrl+S / Ctrl+Z / Ctrl+F）就收不到按键。
 * 这里统一把悬空的焦点还给编辑器：PPTX / DOCX / XLSX 共用，各处不再自己打补丁。
 */
import { OFFICE_EDITOR_ATTR, OFFICE_FOCUS_HOME_ATTR } from "./constants";

/** 展开到编辑器里接收焦点的节点上（节点本身要可聚焦，如 tabIndex=0 / -1）。 */
export const officeFocusHomeProps = { [OFFICE_FOCUS_HOME_ATTR]: "" } as const;

const HOME_SELECTOR = `[${OFFICE_FOCUS_HOME_ATTR}]`;

/** 没有标记、根节点也不可聚焦时：编辑器里第一个可聚焦的容器（PPT 的翻页根节点、Excel 的表格）。 */
const FALLBACK_HOME_SELECTOR = "div[tabindex]";

/** 失焦提交后可以直接回到原处的输入控件（重新聚焦不丢光标位置）。 */
const RETURNABLE_INPUT_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA"]);

/** 节点所在的 Office 编辑器根节点；不在任何 Office 编辑器里时为 null。 */
export function officeEditorOf(node: Element | null): HTMLElement | null {
  return node?.closest<HTMLElement>(`[${OFFICE_EDITOR_ATTR}]`) ?? null;
}

/** 落脚点：带标记的节点 → 可聚焦的编辑器根节点 → 编辑器里第一个可聚焦的容器。 */
function focusHomeOf(editor: HTMLElement): HTMLElement | null {
  if (editor.matches(HOME_SELECTOR)) return editor;
  const marked = editor.querySelector<HTMLElement>(HOME_SELECTOR);
  if (marked) return marked;
  if (editor.hasAttribute("tabindex")) return editor;
  return editor.querySelector<HTMLElement>(FALLBACK_HOME_SELECTOR);
}

/**
 * 焦点悬空：没有任何控件持有焦点，或停在本编辑器里一个已禁用的控件上（点完就变灰的按钮：
 * 它收不到按键，浏览器随后也会把焦点丢到页面上）。
 */
function focusAdrift(editor: HTMLElement): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body || active === document.documentElement) {
    return true;
  }
  return editor.contains(active) && active.matches(":disabled");
}

/**
 * 把焦点放到编辑器的落脚点（查找条、菜单关闭时调用）。
 * 编辑器已卸载或找不到落脚点时不动；返回焦点是否已在落脚点上。
 */
export function focusOfficeEditorHome(editor: HTMLElement | null): boolean {
  if (!editor?.isConnected) return false;
  const home = focusHomeOf(editor);
  if (!home) return false;
  home.focus({ preventScroll: true });
  return document.activeElement === home;
}

/** 某一时刻焦点在编辑器里的位置，之后据此把焦点还回去。 */
export interface OfficeFocusAnchor {
  editor: HTMLElement;
  /** 当时焦点所在的输入框；不在输入框里时为 null。 */
  input: HTMLElement | null;
}

/** 记下当前焦点在哪个 Office 编辑器里；焦点不在 Office 编辑器里时返回 null。 */
export function captureOfficeFocus(): OfficeFocusAnchor | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  const editor = officeEditorOf(active);
  if (!editor) return null;
  return { editor, input: RETURNABLE_INPUT_TAGS.has(active.tagName) ? active : null };
}

/**
 * 焦点悬空时还给编辑器：原来在输入框里的回到同一个输入框，其余到落脚点。
 * 焦点已经在别处（对话框、对话区、另一个控件）时不抢。
 */
export function restoreOfficeFocus(anchor: OfficeFocusAnchor | null): void {
  if (!anchor || !focusAdrift(anchor.editor)) return;
  const { editor, input } = anchor;
  if (input?.isConnected) {
    input.focus({ preventScroll: true });
    if (document.activeElement === input) return;
  }
  focusOfficeEditorHome(editor);
}
