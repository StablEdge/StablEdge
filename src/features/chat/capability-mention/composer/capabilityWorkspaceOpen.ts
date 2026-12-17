/**
 * 「/」菜单选中本对话还没打开的工作区插件（稿 ⑥）：先打开工作区，打开成功再插入包裹；
 * 打开失败不插入，由菜单显示一行失败提示（窗口权限被拒时另有可点的全局提示带用户去授权）。
 *
 * 打开走与对话插件选择器同一个入口 `openPluginEntry`：launch=window 的插件开窗，其余开面板并
 * 锚定到本对话。面板路径不区分成败，按「会话已登记」判定。打开期间焦点可能被面板拿走，
 * 所以选中时先记下触发词处的光标，插入前还原。
 *
 * 外置窗口插件的「已打开」以主窗口开着为准（与「/」菜单一致）：菜单数据还没跟上时它可能已经
 * 开着（例如常驻随启动打开），这时直接算成功，不再开窗，以免把焦点从输入框抢走。
 */
import type { CapabilityRef } from "../../../../entities/chat";
import { caretRange, insertChipAtCaret } from "../../../../components/Chat/chatInput/caretInsert";
import { listPluginWindows, type PluginWindowInfo } from "../../../../platform/pluginWindows";
import { openPluginEntry } from "../../../plugin-window/pluginEntryLaunch";
import { findOpenWindow } from "../../../plugin-window/useOpenPluginWindows";
import type { AvailablePluginWorkspace } from "../../../plugin-workspace/pluginWorkspaceCatalog";
import { usePluginWorkspaceStore } from "../../../plugin-workspace/pluginWorkspaceStore";
import { pluginLeafId } from "../../../../stores/workspaceLayoutTree";
import { createCapabilityChip } from "../ref/capabilityChip";
import { insertCapabilityAtTrigger } from "../ref/capabilityInsert";

/** 有主窗口且它已经开着；读不到窗口列表时按没开处理（走正常打开）。 */
async function launchWindowAlreadyOpen(definition: AvailablePluginWorkspace): Promise<boolean> {
  if (!definition.launchWindowId) return false;
  const windows = await listPluginWindows().catch((): PluginWindowInfo[] => []);
  return findOpenWindow(windows, definition.pluginId, definition.launchWindowId) !== undefined;
}

/** 打开工作区；返回是否打开成功（开窗成功或主窗口已开着，或面板会话已登记）。 */
export async function openPluginWorkspaceForMention(
  definition: AvailablePluginWorkspace,
  threadKey: string,
): Promise<boolean> {
  try {
    if (await launchWindowAlreadyOpen(definition)) return true;
    const outcome = await openPluginEntry({ definition, threadKey, callerShowsFailure: true });
    if (outcome === "window") return true;
    if (outcome === "window_failed") return false;
    const leafId = pluginLeafId(definition.pluginId, definition.workspace.id);
    return Boolean(usePluginWorkspaceStore.getState().sessions[leafId]);
  } catch {
    return false;
  }
}

/** 记下编辑区当前的光标（触发词处）；不在编辑区里时为 null。 */
export function captureTriggerCaret(el: HTMLElement): Range | null {
  return caretRange(el)?.cloneRange() ?? null;
}

/** 把光标还原到记下的位置（编辑区先拿回焦点）。 */
export function restoreTriggerCaret(el: HTMLElement, saved: Range | null): void {
  el.focus();
  const sel = window.getSelection();
  if (!sel || !saved || !el.contains(saved.startContainer)) return;
  sel.removeAllRanges();
  sel.addRange(saved);
}

/** 工作区打开后插入包裹：先按触发词替换，触发词已经不在时插在光标处。 */
export function insertCapabilityAfterOpen(
  el: HTMLElement,
  saved: Range | null,
  ref: CapabilityRef,
): void {
  restoreTriggerCaret(el, saved);
  if (!insertCapabilityAtTrigger(el, ref)) insertChipAtCaret(el, createCapabilityChip(ref));
}
