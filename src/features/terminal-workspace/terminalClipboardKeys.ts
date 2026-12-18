/**
 * 终端里的 Ctrl+Shift+C 复制、Ctrl+Shift+V 粘贴（0.4.7 日志 A1）。
 *
 * xterm 6 不给 Ctrl+Shift+字母生成 C0 控制字符，正式版按下去什么也不发生；开了 devtools 的
 * 包里 Ctrl+Shift+C 还会被 WebView 当成「检查元素」。这里用 `attachCustomKeyEventHandler`
 * 接管：xterm 不再处理这两个组合键，同时 `preventDefault` 掉浏览器默认动作。
 * 粘贴走 `term.paste`（经 onData 写回 PTY，按 bracketed paste 包裹），和右键菜单一致。
 */
import type { Terminal } from "@xterm/xterm";
import { copyTextToClipboard } from "../../components/Layout/projectFiles/fileActions";
import { TERMINAL_COPY_CODE, TERMINAL_PASTE_CODE } from "./constants";

type ClipboardTerm = Pick<Terminal, "hasSelection" | "getSelection" | "paste">;

function clipboardAction(event: KeyboardEvent): "copy" | "paste" | null {
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return null;
  if (event.code === TERMINAL_COPY_CODE) return "copy";
  if (event.code === TERMINAL_PASTE_CODE) return "paste";
  return null;
}

/**
 * xterm 自定义按键处理：返回 `false` 表示 xterm 不处理这个事件。
 * keydown 时执行动作；同一组合键的 keypress / keyup 也一并拦下，不漏给 xterm。
 */
export function handleTerminalClipboardKey(term: ClipboardTerm, event: KeyboardEvent): boolean {
  const action = clipboardAction(event);
  if (!action) return true;
  event.preventDefault();
  event.stopPropagation();
  if (event.type !== "keydown" || event.repeat) return false;
  if (action === "copy") {
    if (term.hasSelection()) void copyTextToClipboard(term.getSelection());
    return false;
  }
  const read = navigator.clipboard?.readText;
  if (!read) return false;
  void read
    .call(navigator.clipboard)
    .then((text) => {
      if (text) term.paste(text);
    })
    .catch(() => undefined);
  return false;
}

export function installTerminalClipboardKeys(term: Terminal): void {
  term.attachCustomKeyEventHandler((event) => handleTerminalClipboardKey(term, event));
}
