import { isMacHost, type NavigatorLike } from "../platform/hostPlatform";
import { isMacOS } from "../platform/os";

/** 快捷键键名里代表「主修饰键」的占位：macOS 显示 ⌘，Windows / Linux 显示 Ctrl。 */
export const MOD_KEY = "Mod";

const MAC_MOD_LABEL = "⌘";
const DEFAULT_MOD_LABEL = "Ctrl";
/** 面向用户的快捷键提示（顶栏搜索框、弹窗角标）统一用两侧带空格的加号。 */
const SHORTCUT_JOINER = " + ";

type NavigatorArg = NavigatorLike | null | undefined;

/** 快捷键文案中的 Mod 键标签（⌘ / Ctrl）。非 Mac 平台不出现 Cmd / ⌘。 */
export function getModKeyLabel(nav?: NavigatorArg): string {
  return isMacHost(nav) ? MAC_MOD_LABEL : DEFAULT_MOD_LABEL;
}

/** 菜单、按钮角标用的紧凑写法：`modShortcut("Alt+Shift+H")` → `Ctrl+Alt+Shift+H` / `⌘+Alt+Shift+H`。 */
export function modShortcut(rest: string, nav?: NavigatorArg): string {
  return `${getModKeyLabel(nav)}+${rest}`;
}

/** 文案里主修饰键的插值名：`{{mod}}+Enter`。 */
export const MOD_KEY_VARIABLE = "mod";

/**
 * i18next 全局默认插值变量：任何文案写 `{{mod}}` 都按平台渲染成 Ctrl / ⌘，
 * 调用点不必逐个传 `{ mod }`；显式传入的同名参数仍优先。
 */
export function modKeyDefaultVariables(nav?: NavigatorArg): Record<string, string> {
  return { [MOD_KEY_VARIABLE]: getModKeyLabel(nav) };
}

/** 按平台格式化快捷键：`formatShortcut([MOD_KEY, "Shift", "F"])` → `Ctrl + Shift + F` / `⌘ + Shift + F`。 */
export function formatShortcut(keys: readonly string[], nav?: NavigatorArg): string {
  return keys.map((key) => (key === MOD_KEY ? getModKeyLabel(nav) : key)).join(SHORTCUT_JOINER);
}

// ---- 以下为 mac 分支专属（保护清单 §58）：macOS 菜单写法的快捷键（⌃⌥⇧⌘ 符号、不加 +），
// 以及把译文里写死的 Ctrl 换成 ⌘。0.4.6 合并时 domode 新增了同名的 `formatShortcut(keys[])`
// （顶栏搜索框等「⌘ + K」写法），mac 这边的组合版改名为 `formatShortcutCombo`。

/**
 * 一个快捷键组合。`mod` 是平台主修饰键（macOS ⌘ / 其它 Ctrl）；
 * `ctrl` / `meta` 用于必须写死物理键的组合（如 macOS 的 ⌃⌘H）。
 */
export interface ShortcutCombo {
  key: string;
  mod?: boolean;
  ctrl?: boolean;
  meta?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** macOS 菜单惯用的按键符号；其余键（字母、F2…）原样显示。 */
const MAC_KEY_SYMBOLS: Record<string, string> = {
  Backspace: "⌫",
  Delete: "⌦",
  Enter: "↩",
  Escape: "⎋",
  Tab: "⇥",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/**
 * 把译文里写死的主修饰键（`Ctrl+…` / 德语 `Strg+…`）换成平台写法：macOS 换成 ⌘，其它平台原样返回。
 * 用于判断逻辑已兼容 ⌘、只有提示文案写死 Ctrl 的地方（如「Ctrl + Enter 提交」），
 * 不必为每种语言新增 mac 版词条，Windows 文案逐字不变。
 */
export function localizeModKeyText(text: string, mac: boolean = isMacOS()): string {
  return mac ? text.replace(/\b(?:Ctrl|Strg)(?=\s*\+)/g, "⌘") : text;
}

/**
 * 按平台格式化快捷键文案：
 * - macOS：按系统菜单的顺序 ⌃⌥⇧⌘ 拼符号、不加 "+"，如 `⌃⌘H`、`⌥⇧F`、`⌘⌫`；
 * - 其它平台：`Ctrl+Shift+Alt+Key`（与项目里原有的写法一致，Windows 文案不变）。
 */
export function formatShortcutCombo(combo: ShortcutCombo, mac: boolean = isMacOS()): string {
  const key = combo.key.length === 1 ? combo.key.toUpperCase() : combo.key;
  if (mac) {
    return [
      combo.ctrl && "⌃",
      combo.alt && "⌥",
      combo.shift && "⇧",
      (combo.mod || combo.meta) && "⌘",
      MAC_KEY_SYMBOLS[key] ?? key,
    ]
      .filter(Boolean)
      .join("");
  }
  return [
    (combo.mod || combo.ctrl) && "Ctrl",
    combo.meta && "Win",
    combo.shift && "Shift",
    combo.alt && "Alt",
    key,
  ]
    .filter(Boolean)
    .join("+");
}

/** 译文里「Ctrl/Strg + [Shift/Umschalt/Alt +]… + 单个字母或数字」这样的组合。 */
const MOD_COMBO_IN_TEXT = /\b(?:Ctrl|Strg)\+((?:(?:Shift|Umschalt|Alt)\+)*)([A-Za-z0-9])\b/g;

/**
 * 把译文里写死的「Ctrl+字母」组合整体换成 macOS 菜单写法（`Ctrl+Z` → `⌘Z`、`Ctrl+Shift+Z` → `⇧⌘Z`），
 * 其它平台原样返回。与 `localizeModKeyText` 的区别：这里只认紧凑写法的字母 / 数字组合，并去掉 "+"，
 * 用于 Office 工具提示、确认框这类「撤销（Ctrl+Z）」的文案；Windows 文案逐字不变。
 */
export function localizeShortcutText(text: string, mac: boolean = isMacOS()): string {
  if (!mac) return text;
  return text.replace(MOD_COMBO_IN_TEXT, (_match, modifiers: string, key: string) =>
    formatShortcutCombo(
      { key, mod: true, shift: /Shift|Umschalt/.test(modifiers), alt: /Alt/.test(modifiers) },
      true,
    ),
  );
}
