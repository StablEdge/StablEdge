/**
 * 离开有未保存修改的插件标签前的拦截点（方案 §3.4 E4「关闭前提示」）。
 *
 * 关闭标签、换成别的主体会卸载插件 iframe、关会话，插件里没保存的修改随之丢失，必须先确认。
 * 切走 / 换分屏时，已在保活登记里的标签只是隐藏（会话与修改都在），不再拦；不在登记里的
 * （没有常驻实例）仍按「换下即卸载」拦截。
 * `stores` 里的切换 / 关闭动作先问这里；有待确认项就不执行，由确认框（`PluginEditorLeaveConfirm`）
 * 选择保存 / 放弃 / 取消后再调用 `proceed`。本模块只依赖 zustand、标签类型与保活登记，stores 引用它不成环。
 */
import { create } from "zustand";
import type { FileEditorTab } from "../../stores/editorTabs";
import { isPluginEditorKeptAlive } from "./pluginEditorKeepAlive";
import {
  pluginTabLeftByClose,
  pluginTabLeftBySwitch,
  type PluginLeaveState,
} from "./pluginEditorTabActions";

export interface PluginLeaveRequest {
  path: string;
  name: string;
  instanceId: string | null;
  /** 确认后重新执行原动作；届时标签已不再 dirty，不会再次被拦。 */
  proceed: () => void;
}

interface PluginLeaveStoreState {
  pending: PluginLeaveRequest | null;
  /** 「保存」已转交插件、正等写回结果。 */
  saving: boolean;
}

export const usePluginEditorLeaveStore = create<PluginLeaveStoreState>(() => ({
  pending: null,
  saving: false,
}));

/**
 * `leaving` 非空（将被卸载的 dirty 插件标签）时登记待确认并返回 true，调用方应直接返回。
 * 已有待确认项时不覆盖（批量关闭只问第一个），同样视为已拦截。
 */
export function interceptPluginLeave(leaving: FileEditorTab | null, proceed: () => void): boolean {
  if (!leaving) return false;
  if (usePluginEditorLeaveStore.getState().pending) return true;
  usePluginEditorLeaveStore.setState({
    pending: {
      path: leaving.path,
      name: leaving.name,
      instanceId: leaving.pluginEditor?.instanceId ?? null,
      proceed,
    },
  });
  return true;
}

/** 换下的标签有常驻实例时只会被隐藏，不算离开。 */
function unmountedBySwitch(tab: FileEditorTab | null): FileEditorTab | null {
  return tab && !isPluginEditorKeptAlive(tab.id) ? tab : null;
}

/** 激活 `targetId`（可指定分屏）前的拦截。 */
export function guardPluginSwitch(
  state: PluginLeaveState,
  targetId: string,
  proceed: () => void,
  paneId?: string,
): boolean {
  const leaving = unmountedBySwitch(pluginTabLeftBySwitch(state, targetId, paneId));
  return interceptPluginLeave(leaving, proceed);
}

/** 关闭 `tabId`、或把它换成别的主体（如改用内置编辑器）前的拦截。 */
export function guardPluginClose(
  state: PluginLeaveState,
  tabId: string,
  proceed: () => void,
): boolean {
  return interceptPluginLeave(pluginTabLeftByClose(state, tabId), proceed);
}

/** 把 dirty 插件标签换成另一个插件编辑器前的拦截（同一插件只是激活，不拦）。 */
export function guardPluginRebind(
  state: PluginLeaveState,
  path: string,
  binding: { pluginId: string; editorId: string },
  proceed: () => void,
): boolean {
  const leaving = pluginTabLeftByClose(state, path);
  const same =
    leaving?.pluginEditor?.pluginId === binding.pluginId &&
    leaving?.pluginEditor?.editorId === binding.editorId;
  return interceptPluginLeave(same ? null : leaving, proceed);
}

/**
 * 把 `tabId` 移到 `paneId`：目标分屏原先的标签被换下，标签自身换分屏。有常驻实例的两者都只是
 * 换个槽位显示 / 隐藏（iframe 不动），不拦；没有常驻实例的仍按重挂载拦。
 */
export function guardPluginMove(
  state: PluginLeaveState,
  tabId: string,
  paneId: string,
  proceed: () => void,
): boolean {
  const moved = state.tabPaneId?.[tabId] !== paneId ? pluginTabLeftByClose(state, tabId) : null;
  const leaving =
    unmountedBySwitch(pluginTabLeftBySwitch(state, tabId, paneId)) ?? unmountedBySwitch(moved);
  return interceptPluginLeave(leaving, proceed);
}

/** 取出并清空待确认项。 */
export function takePluginLeave(): PluginLeaveRequest | null {
  const pending = usePluginEditorLeaveStore.getState().pending;
  if (pending) usePluginEditorLeaveStore.setState({ pending: null });
  return pending;
}
