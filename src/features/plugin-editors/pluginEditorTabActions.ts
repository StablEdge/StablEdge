/**
 * 插件编辑器标签的纯状态变换（方案 §3.4 E2/E4）。`stores/editorFileActions` 只留调用点，
 * 绑定 / 解绑 / 保存转交的规则集中在这里，便于单测且不在 stores 里继续扩张。
 */
import { isFileTab, newFileTab, type EditorTab, type FileEditorTab } from "../../stores/editorTabs";
import { isPluginEditorHidden } from "./pluginEditorKeepAlive";
import { requestPluginEditorSave } from "./pluginEditorSaveChannel";

/** 把文件标签切成插件主体：宿主不持有正文，内容清空、只读、脏标记归零。 */
function asPluginTab(tab: FileEditorTab, pluginId: string, editorId: string): FileEditorTab {
  return {
    ...tab,
    pluginEditor: { pluginId, editorId, instanceId: null },
    loading: false,
    deferred: null,
    error: null,
    content: "",
    original: "",
    dirty: false,
    readOnly: true,
    oversized: false,
  };
}

function findFileTab(tabs: readonly EditorTab[], path: string): FileEditorTab | null {
  const tab = tabs.find((t) => isFileTab(t) && t.path === path);
  return tab && isFileTab(tab) ? tab : null;
}

/**
 * 用插件打开：已有同一插件或有未保存修改时只激活（由用户先保存或放弃），否则切主体；
 * 没有标签时追加一个插件标签。返回新的 tabs（未变时与入参同一引用）。
 */
export function applyOpenPluginEditor(
  tabs: EditorTab[],
  path: string,
  pluginId: string,
  editorId: string,
): EditorTab[] {
  const existing = findFileTab(tabs, path);
  if (!existing) return [...tabs, asPluginTab(newFileTab(path), pluginId, editorId)];
  const same =
    existing.pluginEditor?.pluginId === pluginId && existing.pluginEditor?.editorId === editorId;
  if (same || existing.dirty) return tabs;
  return tabs.map((t) => (t === existing ? asPluginTab(existing, pluginId, editorId) : t));
}

/** 会话打开 / 关闭后回填实例 id；标签已不是插件主体时不动。 */
export function bindPluginInstance(
  tabs: EditorTab[],
  path: string,
  instanceId: string | null,
): EditorTab[] {
  return tabs.map((t) =>
    isFileTab(t) && t.path === path && t.pluginEditor
      ? { ...t, pluginEditor: { ...t.pluginEditor, instanceId } }
      : t,
  );
}

/** 解除插件绑定、交回内置编辑器（随后由调用方按内置路径加载内容）。 */
export function unbindPluginEditor(tabs: EditorTab[], path: string): EditorTab[] {
  return tabs.map((t) =>
    isFileTab(t) && t.path === path
      ? { ...t, pluginEditor: null, readOnly: false, loading: true, dirty: false }
      : t,
  );
}

/** 判定「会不会卸载一个有未保存修改的插件标签」所需的编辑器状态子集。 */
export interface PluginLeaveState {
  tabs: EditorTab[];
  activeKey: string | null;
  activePaneId?: string;
  tabPaneId?: Record<string, string>;
  panes?: ReadonlyArray<{ id: string; activeTabId: string | null }>;
}

function dirtyPluginTab(tabs: readonly EditorTab[], id: string | null): FileEditorTab | null {
  if (!id) return null;
  const tab = tabs.find((t) => t.id === id);
  return tab && isFileTab(tab) && tab.pluginEditor && tab.dirty ? tab : null;
}

/**
 * 激活 `targetId` 会把哪个有未保存修改的插件标签换下去（编辑器只渲染各分屏的当前标签）。
 * 只答「换下谁」；换下是隐藏（有常驻实例）还是卸载，由 leave guard 按保活登记判断。
 * 目标分屏缺省按标签归属，新标签落在当前分屏。
 */
export function pluginTabLeftBySwitch(
  state: PluginLeaveState,
  targetId: string,
  paneId?: string,
): FileEditorTab | null {
  const targetPane = paneId ?? state.tabPaneId?.[targetId] ?? state.activePaneId;
  const shown = state.panes?.find((p) => p.id === targetPane)?.activeTabId ?? null;
  const focused = targetPane === state.activePaneId ? state.activeKey : null;
  for (const id of [shown, focused]) {
    const tab = id !== targetId ? dirtyPluginTab(state.tabs, id) : null;
    if (tab) return tab;
  }
  return null;
}

/** 关闭 `tabId` 是否会丢掉插件里未保存的修改。 */
export function pluginTabLeftByClose(state: PluginLeaveState, tabId: string): FileEditorTab | null {
  return dirtyPluginTab(state.tabs, tabId);
}

/**
 * 插件标签的保存：宿主不持有正文，绝不走 `FS_WRITE_TEXT`，只转交插件经
 * `editor.save_document` 写回。返回 true 表示这是插件标签（调用方不再走内置保存）。
 *
 * 快捷键 / 工具栏保存只发给可见的实例：隐藏（保活中）的不推，免得用户看不到的插件弹框或写盘。
 * 离开确认框里的「保存」不走这里，经 `requestPluginEditorSaveAndWait` 仍可显式发给隐藏实例。
 */
export function forwardPluginEditorSave(tab: FileEditorTab): boolean {
  if (!tab.pluginEditor) return false;
  if (isPluginEditorHidden(tab.id)) return true;
  requestPluginEditorSave(tab.pluginEditor.instanceId);
  return true;
}
