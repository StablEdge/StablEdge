/**
 * 输入框编辑区 → 「/」菜单的登记表（按编辑区元素存，WeakMap 不留引用）。
 *
 * 菜单组件挂在 `ChatComposer` 里，键盘事件却由 `useComposerHandlers` 在编辑区上统一处理；
 * 输入框包裹的悬停卡挂在 `ComposerEditable` 里，又要知道当前档位能不能用本地能力。
 * 三处不在同一层，通过这张表按 `event.currentTarget` / 编辑区元素找到对应的菜单。
 */
import type { KeyboardEvent } from "react";

export interface ComposerCapabilityEntry {
  /** 当前档位是否允许本地 MCP / CLI。 */
  localAllowed: boolean;
  /** 档位本身不给本地能力时，档位名的 i18n 键（模式提示写出「Chat 模式下不可用」）。 */
  modeLabelKey?: string;
  /** 输入框所属对话的锚点键（悬停卡的「接入方式」按它看本对话的点亮 / 打开状态）。 */
  threadKey?: string;
  /** 「切到 Agent ›」；没有 Agent 可用时为 undefined。 */
  switchToAgent?: () => void;
  /** 菜单打开时消化方向键 / Enter / Tab / Esc；返回是否已处理。 */
  handleKey: (event: KeyboardEvent<HTMLElement>) => boolean;
}

const registry = new WeakMap<HTMLElement, () => ComposerCapabilityEntry>();

/** 登记；`read` 每次取最新值。返回注销函数。 */
export function registerComposerCapability(
  editable: HTMLElement,
  read: () => ComposerCapabilityEntry,
): () => void {
  registry.set(editable, read);
  return () => {
    if (registry.get(editable) === read) registry.delete(editable);
  };
}

export function composerCapabilityEntry(
  editable: HTMLElement | null,
): ComposerCapabilityEntry | null {
  return (editable && registry.get(editable)?.()) ?? null;
}

/** `useComposerHandlers` 调：菜单打开时把按键交给它。 */
export function dispatchCapabilityMenuKey(event: KeyboardEvent<HTMLElement>): boolean {
  return composerCapabilityEntry(event.currentTarget)?.handleKey(event) ?? false;
}
