/**
 * 通用编辑菜单的目标识别与命令执行（纯 DOM，不依赖 React）。
 *
 * 宿主关掉了 WebView 原生右键菜单（见 `src-tauri/src/app_lifecycle/webview_menu.rs`），
 * 没有自绘菜单的输入框和选中文字靠这里补回剪切 / 复制 / 粘贴 / 全选。
 */

/** 可弹编辑菜单的 `<input type>`；勾选框、按钮、文件框等没有文本可编辑。 */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "text",
  "search",
  "url",
  "email",
  "tel",
  "password",
  "number",
]);

/**
 * 自带编辑模型的组件：它们用隐藏 textarea 接键盘，选区不在 textarea 上；通用菜单对它们无效。
 * 标了 `data-native-edit-menu="off"` 的区域同样跳过。
 */
const EDIT_MENU_EXCLUDED_SELECTOR = '.monaco-editor, .xterm, [data-native-edit-menu="off"]';

/**
 * 不支持选区 API 的输入框（HTML 规范：`selectionStart` 为 null，`setSelectionRange` 抛 InvalidStateError）。
 * 拿不到选区，只给粘贴与全选，还原时只聚焦。
 */
const NO_SELECTION_INPUT_TYPES: ReadonlySet<string> = new Set(["email", "number"]);

/** 密码框只允许粘贴与全选，不允许把内容剪切 / 复制出去。 */
const SECRET_INPUT_TYPE = "password";

export type TextField = HTMLInputElement | HTMLTextAreaElement;

export type EditTarget =
  | { kind: "field"; element: TextField; start: number; end: number }
  | { kind: "editable"; element: HTMLElement; range: Range | null }
  | { kind: "selection"; range: Range };

export interface EditMenuAvailability {
  cut: boolean;
  copy: boolean;
  paste: boolean;
  selectAll: boolean;
  /** 只读区域选中文字时只给「复制」。 */
  editable: boolean;
}

function isTextField(element: Element): element is TextField {
  if (element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(element.type);
}

function supportsSelection(field: TextField): boolean {
  return !(field instanceof HTMLInputElement && NO_SELECTION_INPUT_TYPES.has(field.type));
}

function currentRange(within?: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (within && !within.contains(range.commonAncestorContainer)) return null;
  return range.cloneRange();
}

function editableRoot(element: HTMLElement): HTMLElement {
  let root = element;
  while (root.parentElement?.isContentEditable) root = root.parentElement;
  return root;
}

/** 从 contextmenu 事件目标解析出可编辑目标；都不是时看有没有选中文字。 */
export function resolveEditTarget(target: EventTarget | null): EditTarget | null {
  const element = target instanceof Element ? target : null;
  if (element?.closest(EDIT_MENU_EXCLUDED_SELECTOR)) return null;
  const field = element?.closest("input, textarea");
  if (field && isTextField(field)) {
    return {
      kind: "field",
      element: field,
      start: field.selectionStart ?? 0,
      end: field.selectionEnd ?? 0,
    };
  }
  if (element instanceof HTMLElement && element.isContentEditable) {
    const root = editableRoot(element);
    return { kind: "editable", element: root, range: currentRange(root) };
  }
  const range = currentRange();
  return range ? { kind: "selection", range } : null;
}

function fieldLocked(field: TextField): boolean {
  return field.readOnly || field.disabled;
}

export function editMenuAvailability(
  target: EditTarget,
  clipboardReadable: boolean,
): EditMenuAvailability {
  if (target.kind === "selection") {
    return { cut: false, copy: true, paste: false, selectAll: false, editable: false };
  }
  if (target.kind === "editable") {
    const hasSelection = Boolean(target.range);
    return {
      cut: hasSelection,
      copy: hasSelection,
      paste: clipboardReadable,
      selectAll: Boolean(target.element.textContent),
      editable: true,
    };
  }
  const { element, start, end } = target;
  const hasSelection =
    supportsSelection(element) && end > start && element.type !== SECRET_INPUT_TYPE;
  const locked = fieldLocked(element);
  return {
    cut: hasSelection && !locked,
    copy: hasSelection,
    paste: clipboardReadable && !locked,
    selectAll: element.value.length > 0,
    editable: true,
  };
}

/** 点菜单项时焦点已在菜单上，先把焦点与选区还给目标。 */
function restore(target: EditTarget): void {
  const selection = window.getSelection();
  if (target.kind === "field") {
    target.element.focus();
    if (supportsSelection(target.element)) {
      target.element.setSelectionRange(target.start, target.end);
    }
    return;
  }
  if (target.kind === "editable") target.element.focus();
  const { range } = target;
  if (!range) return;
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export type EditCommand = "cut" | "copy" | "paste" | "selectAll";

/** `insertText` 走浏览器编辑管线：保留撤销栈，并触发 React 能收到的 input 事件。 */
async function paste(target: EditTarget): Promise<void> {
  const text = await navigator.clipboard.readText();
  if (!text) return;
  restore(target);
  document.execCommand("insertText", false, text);
}

function selectAll(target: EditTarget): void {
  if (target.kind === "field") {
    target.element.focus();
    target.element.select();
    return;
  }
  if (target.kind !== "editable") return;
  target.element.focus();
  const range = document.createRange();
  range.selectNodeContents(target.element);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export async function runEditCommand(target: EditTarget, command: EditCommand): Promise<void> {
  if (command === "paste") return paste(target);
  if (command === "selectAll") return selectAll(target);
  restore(target);
  document.execCommand(command);
}
