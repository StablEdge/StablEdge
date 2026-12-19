/**
 * 常驻输入框上的编辑按键 → 编辑命令（设计 7.1～7.3），纯函数，不碰 DOM。
 * editKeymap.handle 调它：返回 null 表示不是编辑键，交给批 1 的导航；返回命令就由 editKeymap 执行，
 * `preventDefault` 为 false 的命令要让浏览器继续把字符 / 组字送进输入框（打字进入「输入」状态时）。
 *
 * 三种状态：ready（就绪，没在编辑）、enter（打字开始的「输入」，方向键 = 提交并移动）、
 * edit（F2 / 双击 / 编辑栏进入的「编辑」，方向键在文字里移动光标）。
 * 组字期间（isComposing 或 keyCode 229）一律返回 null，回车选词、方向键翻候选都不拦。
 * macOS：⌥+键在 Mac 键盘上就是打字（德语布局 ⌥L = @、美式 ⌥C = ç），不带 ⌘ / ⌃、产生单个字符时
 * 与普通打字一样开始编辑。Windows 上 Alt 组合照旧不算打字。
 */
import { isMacOS } from "../../../platform/os";

export type EditMode = "ready" | "enter" | "edit";
export type MoveDir = "up" | "down" | "left" | "right";

export type EditKeyInput = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode?: number;
};

export type EditCommand =
  | { type: "begin"; keep: boolean; preventDefault: boolean } // keep=true 带原值进入编辑（F2），false 清空后输入
  | { type: "commit"; move: MoveDir | null; fillSelection: boolean }
  | { type: "cancel" }
  | { type: "newline" }
  | { type: "clear" }
  | { type: "undo" }
  | { type: "redo" };

const IME_KEY_CODE = 229;
const ARROWS: Record<string, MoveDir> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** macOS 上 ⌥ 打出的单个字符（不带 ⌘ / ⌃）。 */
function isMacOptionChar(e: EditKeyInput, mac: boolean): boolean {
  return mac && e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1;
}

function isPrintable(e: EditKeyInput): boolean {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
}

function readyCommand(e: EditKeyInput, mod: boolean, mac: boolean): EditCommand | null {
  const key = e.key.toLowerCase();
  if (mod && !e.altKey && key === "z") return e.shiftKey ? { type: "redo" } : { type: "undo" };
  if (mod && !e.altKey && !e.shiftKey && key === "y") return { type: "redo" };
  if (isMacOptionChar(e, mac)) return { type: "begin", keep: false, preventDefault: false };
  if (mod || e.altKey) return null;
  if (e.key === " " && e.shiftKey) return null; // Shift+空格选整行，归批 1 导航
  if (e.key === "Delete") return { type: "clear" };
  if (e.key === "Backspace") return { type: "begin", keep: false, preventDefault: true };
  if (e.key === "F2") return { type: "begin", keep: true, preventDefault: true };
  if (e.key === "Process" || isPrintable(e))
    return { type: "begin", keep: false, preventDefault: false };
  return null;
}

function editingCommand(e: EditKeyInput, mode: EditMode, mod: boolean): EditCommand | null {
  if (e.key === "Escape") return { type: "cancel" };
  if (e.key === "Enter") {
    if (e.altKey) return { type: "newline" };
    if (mod) return { type: "commit", move: null, fillSelection: true };
    return { type: "commit", move: e.shiftKey ? "up" : "down", fillSelection: false };
  }
  if (e.key === "Tab" && !mod && !e.altKey) {
    return { type: "commit", move: e.shiftKey ? "left" : "right", fillSelection: false };
  }
  const arrow = ARROWS[e.key];
  if (arrow && mode === "enter" && !mod && !e.altKey && !e.shiftKey) {
    return { type: "commit", move: arrow, fillSelection: false };
  }
  return null;
}

export function decideEditKey(
  e: EditKeyInput,
  mode: EditMode,
  mac: boolean = isMacOS(),
): EditCommand | null {
  if (e.isComposing || e.keyCode === IME_KEY_CODE) return null;
  const mod = e.ctrlKey || e.metaKey;
  return mode === "ready" ? readyCommand(e, mod, mac) : editingCommand(e, mode, mod);
}
