/**
 * 快捷键录制：把一次 keydown 变成规范化字符串（与宿主 accelerator 同一套规则）。
 *
 * 主键按 `KeyboardEvent.code` 取，不看 `key`：Alt / Shift 组合下 `key` 会变成别的字符，
 * 不同键盘布局下也不一样，而宿主注册用的是物理键。
 */
import {
  HOTKEY_DISPLAY_JOINER,
  HOTKEY_JOINER,
  HOTKEY_MAX_FUNCTION_KEY,
  HOTKEY_MODIFIERS,
  HOTKEY_NONE,
  HOTKEY_PENDING_SUFFIX,
  HOTKEY_PRIMARY_MODIFIERS,
  type HotkeyModifier,
} from "./constants";
import { isMacOS } from "../../../platform/os";

/** mac 上按系统习惯显示修饰键：规范写法里的 `Win` 在 mac 上就是 ⌘，`Alt` 是 ⌥（保护清单 §70）。 */
const MAC_MODIFIER_LABELS: Readonly<Record<HotkeyModifier, string>> = {
  Ctrl: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Win: "⌘",
};

function displayPart(part: string): string {
  if (!isMacOS()) return part;
  return MAC_MODIFIER_LABELS[part as HotkeyModifier] ?? part;
}

export interface HotkeyKeyEvent {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type HotkeyCapture =
  | { kind: "pending"; modifiers: HotkeyModifier[] }
  | { kind: "complete"; hotkey: string }
  | { kind: "invalid"; reason: "no_primary_modifier" | "unsupported_key" }
  | { kind: "cancel" }
  | { kind: "clear" };

const MODIFIER_CODES: ReadonlySet<string> = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);
const CANCEL_CODE = "Escape";
const CLEAR_CODES: ReadonlySet<string> = new Set(["Backspace", "Delete"]);
const LETTER_CODE = /^Key([A-Z])$/;
const DIGIT_CODE = /^Digit([0-9])$/;
const FUNCTION_CODE = /^F([1-9]|1[0-9]|2[0-4])$/;

function modifiersOf(event: HotkeyKeyEvent): HotkeyModifier[] {
  const held: Record<HotkeyModifier, boolean> = {
    Ctrl: event.ctrlKey,
    Alt: event.altKey,
    Shift: event.shiftKey,
    Win: event.metaKey,
  };
  return HOTKEY_MODIFIERS.filter((modifier) => held[modifier]);
}

/** 主键名（A-Z、0-9、F1-F24）；不支持的键返回 null。 */
export function hotkeyMainKeyOf(code: string): string | null {
  const letter = LETTER_CODE.exec(code);
  if (letter) return letter[1];
  const digit = DIGIT_CODE.exec(code);
  if (digit) return digit[1];
  const fn = FUNCTION_CODE.exec(code);
  if (fn && Number(fn[1]) <= HOTKEY_MAX_FUNCTION_KEY) return code;
  return null;
}

export function captureHotkey(event: HotkeyKeyEvent): HotkeyCapture {
  const modifiers = modifiersOf(event);
  if (MODIFIER_CODES.has(event.code)) return { kind: "pending", modifiers };
  if (modifiers.length === 0 && event.code === CANCEL_CODE) return { kind: "cancel" };
  if (modifiers.length === 0 && CLEAR_CODES.has(event.code)) return { kind: "clear" };
  const main = hotkeyMainKeyOf(event.code);
  if (!main) return { kind: "invalid", reason: "unsupported_key" };
  if (!modifiers.some((modifier) => HOTKEY_PRIMARY_MODIFIERS.has(modifier))) {
    return { kind: "invalid", reason: "no_primary_modifier" };
  }
  return { kind: "complete", hotkey: [...modifiers, main].join(HOTKEY_JOINER) };
}

/** 「Alt+A」→「Alt + A」；不用快捷键时返回空串，由调用方显示「未设置」。 */
export function formatHotkey(hotkey: string): string {
  if (hotkey === HOTKEY_NONE) return "";
  return hotkey.split(HOTKEY_JOINER).map(displayPart).join(HOTKEY_DISPLAY_JOINER);
}

/** 只按住修饰键时的提示：「Ctrl + Alt + …」。 */
export function formatPendingHotkey(modifiers: readonly HotkeyModifier[]): string {
  return [...modifiers.map(displayPart), HOTKEY_PENDING_SUFFIX].join(HOTKEY_DISPLAY_JOINER);
}
