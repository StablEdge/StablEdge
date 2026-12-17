import { isMacHost, type NavigatorLike } from "../platform/hostPlatform";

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
