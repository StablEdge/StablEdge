/**
 * 编辑器根节点上的查找快捷键：Ctrl/Cmd+F 打开（已打开则重新聚焦并全选）、F3 下一个、
 * Shift+F3 上一个；传了 onOpenReplace 时 Ctrl+H 打开替换。焦点在画布、正文、缩略图栏或查找条里
 * 都生效（事件都会经过根节点）。
 *
 * Ctrl+H 在窗口级是「隐藏窗口」（components/chrome/useHideShortcut），它先拿到按键：声明了替换的
 * 编辑器根节点带 OFFICE_FIND_REPLACE_ATTR，窗口级用 ownsOfficeReplaceShortcut 判断后让位。
 * macOS 上 Cmd+H 是系统的「隐藏」，不让位；替换在 macOS 上改用 ⌥⌘F（同 Pages / Xcode 的「查找并替换」），
 * 下一个 / 上一个除 F3 / Shift+F3 外再认 ⌘G / ⇧⌘G（macOS 通用的「查找下一个」）。保护清单：Office ⌘ 适配。
 *
 * 挂在根节点的捕获阶段：先于画布 / 正文自己的按键处理。工作区级的 Ctrl+F 分发
 * （workspace-search/dispatch）遇到 Office 编辑器内的事件会让位，不会同时打开对话查找。
 * 查找条内的 Enter / Esc / Alt+C / Alt+W 由 OfficeFindBar 自己处理，这里不管。
 */
import { useEffect, useRef, type RefObject } from "react";
import { isMacOS } from "../../platform/os";
import {
  CODE_REPLACE,
  CODE_REPLACE_MAC,
  KEY_F3,
  KEY_FIND,
  KEY_FIND_NEXT_MAC,
  OFFICE_FIND_PREFILL_MAX_CHARS,
  OFFICE_FIND_REPLACE_ATTR,
} from "./constants";

export interface OfficeFindHotkeyHandlers {
  /** 打开查找条；`prefill` 是根节点内选中的短文字（单行、不超过上限），没有为 null。 */
  onOpen: (prefill: string | null) => void;
  onNext: () => void;
  onPrev: () => void;
  /**
   * Ctrl+H 打开替换（参数同 onOpen）。传了就给根节点加 OFFICE_FIND_REPLACE_ATTR，
   * 窗口级的「隐藏窗口」在编辑器里让位；不传则 Ctrl+H 照旧隐藏窗口。
   */
  onOpenReplace?: (prefill: string | null) => void;
  /** 为 false 时 F3 / Shift+F3 不处理（查找条没开）。 */
  open: boolean;
  /**
   * 整体停用（例如正在加载）。根节点晚于首次渲染才挂载时，先传 true、挂好后改 false，
   * hook 会在它变化时重新绑定监听。
   */
  disabled?: boolean;
}

/** 保留旧名供调用方使用；统一走 platform/os 的判定。 */
export function isMacPlatform(): boolean {
  return isMacOS();
}

export function isOfficeFindOpenShortcut(event: KeyboardEvent, isMac = isMacPlatform()): boolean {
  const mod = isMac ? event.metaKey : event.ctrlKey;
  return mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === KEY_FIND;
}

/**
 * 打开替换：Windows Ctrl+H（只认 Ctrl）；macOS ⌥⌘F（⌘H 是系统「隐藏」，⌃H 不合 mac 习惯）。
 * 都按物理键位认：⌥ 会把 key 变成「ƒ」之类的字符，只有 code 稳定。
 */
export function isOfficeReplaceShortcut(event: KeyboardEvent, isMac = isMacPlatform()): boolean {
  if (isMac) {
    return (
      event.metaKey &&
      event.altKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      event.code === CODE_REPLACE_MAC
    );
  }
  return (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.code === CODE_REPLACE
  );
}

/**
 * 窗口级快捷键用：这次 Ctrl+H 是否归焦点所在的 Office 编辑器（它声明了替换能力）。
 * 是就让位，不拦、不阻止默认行为，交给编辑器根节点上的监听。
 */
export function ownsOfficeReplaceShortcut(event: KeyboardEvent, isMac = isMacPlatform()): boolean {
  // 只关乎 Windows 的 Ctrl+H；macOS 的替换键不和「隐藏窗口」撞，窗口级不必让位。
  if (isMac || !isOfficeReplaceShortcut(event, false)) return false;
  const target = event.target as Element | null;
  if (!target || typeof target.closest !== "function") return false;
  return target.closest(`[${OFFICE_FIND_REPLACE_ATTR}]`) !== null;
}

/** 下一个 / 上一个（带 Shift）：F3；macOS 上再认 ⌘G（不带 ⌃ / ⌥）。 */
export function isOfficeFindStepShortcut(event: KeyboardEvent, isMac = isMacPlatform()): boolean {
  if (event.key === KEY_F3 && !event.ctrlKey && !event.metaKey && !event.altKey) return true;
  return (
    isMac &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.key.toLowerCase() === KEY_FIND_NEXT_MAC
  );
}

/** 根节点内选中的文字，可用于预填；多行、过长或不在根节点内返回 null。 */
export function selectionPrefill(root: HTMLElement): string | null {
  const selection = typeof window === "undefined" ? null : window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const anchor = selection.anchorNode;
  if (!anchor || !root.contains(anchor)) return null;
  const text = selection.toString();
  if (!text.trim() || /[\r\n]/.test(text) || text.length > OFFICE_FIND_PREFILL_MAX_CHARS)
    return null;
  return text;
}

export function useOfficeFindHotkeys(
  rootRef: RefObject<HTMLElement | null>,
  handlers: OfficeFindHotkeyHandlers,
): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  const enabled = !handlers.disabled;
  const replaceable = enabled && handlers.onOpenReplace !== undefined;

  // 声明替换能力：窗口级 Ctrl+H 据此让位。
  useEffect(() => {
    const root = rootRef.current;
    if (!replaceable || !root) return;
    root.setAttribute(OFFICE_FIND_REPLACE_ATTR, "");
    return () => root.removeAttribute(OFFICE_FIND_REPLACE_ATTR);
  }, [rootRef, replaceable]);

  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (current.disabled || event.isComposing) return;
      if (isOfficeFindOpenShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        current.onOpen(selectionPrefill(root));
        return;
      }
      if (current.onOpenReplace && isOfficeReplaceShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        current.onOpenReplace(selectionPrefill(root));
        return;
      }
      if (current.open && isOfficeFindStepShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) current.onPrev();
        else current.onNext();
      }
    };
    root.addEventListener("keydown", onKeyDown, { capture: true });
    return () => root.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [rootRef, enabled]);
}
