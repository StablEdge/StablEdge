/**
 * 文件树快捷键（对齐 VS Code 资源管理器）：菜单右侧的提示与键盘处理共用这一张表。
 * 只在文件面板内有焦点时生效，输入框 / 编辑区里的按键不拦截。
 */
import type { KeyboardEvent } from "react";
import { getModKeyLabel } from "../../../i18n/modKey";
import type { FileMenuHandlers } from "./fileMenuHandlers";
import type { MenuTarget } from "./useFileContextMenu";

export type FileTreeShortcut =
  | "findInFolder"
  | "cut"
  | "copy"
  | "paste"
  | "copyPath"
  | "copyRelativePath"
  | "rename"
  | "delete";

interface KeyCombo {
  key: string;
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

const COMBOS: Record<FileTreeShortcut, KeyCombo> = {
  findInFolder: { key: "F", shift: true, alt: true },
  cut: { key: "X", mod: true },
  copy: { key: "C", mod: true },
  paste: { key: "V", mod: true },
  copyPath: { key: "C", shift: true, alt: true },
  copyRelativePath: { key: "C", mod: true, shift: true, alt: true },
  rename: { key: "F2" },
  delete: { key: "Delete" },
};

export function shortcutLabel(shortcut: FileTreeShortcut): string {
  const combo = COMBOS[shortcut];
  return [combo.mod && getModKeyLabel(), combo.shift && "Shift", combo.alt && "Alt", combo.key]
    .filter(Boolean)
    .join("+");
}

function matches(event: KeyboardEvent, combo: KeyCombo): boolean {
  const mod = event.ctrlKey || event.metaKey;
  if (Boolean(combo.mod) !== mod) return false;
  if (Boolean(combo.shift) !== event.shiftKey) return false;
  if (Boolean(combo.alt) !== event.altKey) return false;
  // Alt 组合下 `event.key` 可能是变音字符，按物理键位比较字母。
  if (combo.key.length === 1) return event.code === `Key${combo.key}`;
  return event.key === combo.key;
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

export function matchShortcut(event: KeyboardEvent): FileTreeShortcut | null {
  if (isTextInput(event.target)) return null;
  const hit = (Object.keys(COMBOS) as FileTreeShortcut[]).find((name) =>
    matches(event, COMBOS[name]),
  );
  return hit ?? null;
}

/**
 * 按当前选中项执行快捷键。没有选中时以根目录为目标（粘贴 / 在文件夹中查找）。
 * 返回是否已处理，调用方据此 `preventDefault`。
 */
export function runTreeShortcut(args: {
  shortcut: FileTreeShortcut;
  selectedPaths: string[];
  rootPath: string;
  isDir: (path: string) => boolean;
  handlers: FileMenuHandlers;
  canPaste: boolean;
}): boolean {
  const { shortcut, selectedPaths, rootPath, isDir, handlers } = args;
  const first = selectedPaths[0];
  const focus: MenuTarget = first
    ? { kind: isDir(first) ? "dir" : "file", path: first }
    : { kind: "empty", path: rootPath };
  switch (shortcut) {
    case "findInFolder":
      handlers.onFindInFolder(focus.kind === "file" ? rootPath : focus.path);
      return true;
    case "paste":
      if (!args.canPaste) return false;
      handlers.onPaste(focus);
      return true;
    case "cut":
    case "copy":
    case "delete":
      if (selectedPaths.length === 0) return false;
      if (shortcut === "cut") handlers.onCut(selectedPaths);
      else if (shortcut === "copy") handlers.onCopy(selectedPaths);
      else handlers.onDelete(selectedPaths);
      return true;
    case "copyPath":
    case "copyRelativePath":
    case "rename":
      if (!first) return false;
      if (shortcut === "copyPath") handlers.onCopyAbsPath(first);
      else if (shortcut === "copyRelativePath") handlers.onCopyRelPath(first);
      else handlers.onRename(first);
      return true;
  }
}

/** 选中项是否为目录：以树里渲染出的行为准（目录行带 `data-dir-path`）。 */
export function isDirInTree(container: HTMLElement | null, path: string): boolean {
  if (!container) return false;
  return [...container.querySelectorAll("[data-dir-path]")].some(
    (el) => el.getAttribute("data-dir-path") === path,
  );
}

/** 文件面板根元素的 `onKeyDown`。 */
export function handleTreeKeyDown(
  event: KeyboardEvent,
  args: Omit<Parameters<typeof runTreeShortcut>[0], "shortcut">,
): void {
  const shortcut = matchShortcut(event);
  if (!shortcut) return;
  if (runTreeShortcut({ ...args, shortcut })) {
    event.preventDefault();
    event.stopPropagation();
  }
}
