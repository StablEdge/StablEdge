import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { cancelPluginLeave, discardPluginLeave, savePluginLeave } from "./pluginEditorLeaveActions";
import { usePluginEditorLeaveStore } from "./pluginEditorLeaveGuard";
import {
  registerPluginEditorSaveRequester,
  settlePluginEditorSave,
} from "./pluginEditorSaveChannel";

const { invokeCmd, upsert } = vi.hoisted(() => ({ invokeCmd: vi.fn(), upsert: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));
vi.mock("../system-reminders", () => ({
  useSystemReminderStore: { getState: () => ({ upsert }) },
}));

const PLUGIN_PATH = "/ws/diagram.drawio";
const OTHER_PATH = "/ws/notes.md";
const INSTANCE = "instance-1";

function pluginTab(dirty: boolean): FileEditorTab {
  return {
    ...newFileTab(PLUGIN_PATH),
    loading: false,
    dirty,
    readOnly: true,
    pluginEditor: { pluginId: "com.example.draw", editorId: "drawio", instanceId: INSTANCE },
  };
}

function seed(dirty: boolean) {
  const other = { ...newFileTab(OTHER_PATH), loading: false };
  useEditorStore.setState({
    tabs: [pluginTab(dirty), other],
    activeKey: PLUGIN_PATH,
    documentContentByPath: {},
  });
}

const activeKey = () => useEditorStore.getState().activeKey;
const pending = () => usePluginEditorLeaveStore.getState().pending;
const pluginDirty = () => {
  const tab = useEditorStore.getState().tabs.find((t) => t.id === PLUGIN_PATH);
  return tab?.kind === "file" ? tab.dirty : null;
};

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  upsert.mockReset();
  usePluginEditorLeaveStore.setState({ pending: null, saving: false });
});

describe("leaving a dirty plugin editor tab", () => {
  it("switching tabs is intercepted while the plugin has unsaved changes", () => {
    seed(true);
    useEditorStore.getState().setActive(OTHER_PATH);
    expect(activeKey()).toBe(PLUGIN_PATH);
    expect(pending()?.path).toBe(PLUGIN_PATH);
  });

  it("a clean plugin tab switches without asking", () => {
    seed(false);
    useEditorStore.getState().setActive(OTHER_PATH);
    expect(activeKey()).toBe(OTHER_PATH);
    expect(pending()).toBeNull();
  });

  it("discard clears the dirty mark and completes the switch", () => {
    seed(true);
    useEditorStore.getState().setActive(OTHER_PATH);
    discardPluginLeave();
    expect(activeKey()).toBe(OTHER_PATH);
    expect(pluginDirty()).toBe(false);
    expect(pending()).toBeNull();
  });

  it("cancel stays on the plugin tab and keeps the dirty mark", () => {
    seed(true);
    useEditorStore.getState().setActive(OTHER_PATH);
    cancelPluginLeave();
    expect(activeKey()).toBe(PLUGIN_PATH);
    expect(pluginDirty()).toBe(true);
    expect(pending()).toBeNull();
  });

  it("closing the dirty plugin tab asks first; discard then closes it", () => {
    seed(true);
    useEditorStore.getState().closeTab(PLUGIN_PATH);
    expect(useEditorStore.getState().tabs.some((t) => t.id === PLUGIN_PATH)).toBe(true);
    discardPluginLeave();
    expect(useEditorStore.getState().tabs.some((t) => t.id === PLUGIN_PATH)).toBe(false);
  });

  it("save forwards through the Ctrl+S channel and switches once the plugin wrote back", async () => {
    seed(true);
    const requester = vi.fn(() => {
      useEditorStore.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === PLUGIN_PATH ? { ...t, dirty: false } : t)),
      }));
      settlePluginEditorSave(INSTANCE, true);
    });
    const off = registerPluginEditorSaveRequester(INSTANCE, requester);
    useEditorStore.getState().setActive(OTHER_PATH);

    await expect(savePluginLeave()).resolves.toBe(true);

    expect(requester).toHaveBeenCalledTimes(1);
    expect(activeKey()).toBe(OTHER_PATH);
    off();
  });

  it("a failed save stays on the plugin tab and tells the user", async () => {
    seed(true);
    const off = registerPluginEditorSaveRequester(INSTANCE, () =>
      settlePluginEditorSave(INSTANCE, false),
    );
    useEditorStore.getState().setActive(OTHER_PATH);

    await expect(savePluginLeave()).resolves.toBe(false);

    expect(activeKey()).toBe(PLUGIN_PATH);
    expect(pluginDirty()).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
    off();
  });

  it("selecting another tab in the pane is intercepted too", () => {
    seed(true);
    const paneId = useEditorStore.getState().activePaneId;
    useEditorStore.setState({
      panes: [{ id: paneId, activeTabId: PLUGIN_PATH }],
      tabPaneId: { [PLUGIN_PATH]: paneId, [OTHER_PATH]: paneId },
    });
    useEditorStore.getState().selectTabInPane(paneId, OTHER_PATH);
    expect(pending()?.path).toBe(PLUGIN_PATH);
    discardPluginLeave();
    expect(activeKey()).toBe(OTHER_PATH);
  });
});
