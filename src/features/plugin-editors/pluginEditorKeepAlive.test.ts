// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";
import {
  flushDeferredPluginReload,
  forgetPluginDocumentStamp,
  recordPluginDocumentStamp,
  reloadChangedPluginEditors,
  usePluginEditorReloadStore,
} from "./pluginEditorDiskWatch";
import {
  hidePluginEditorKeepAlive,
  isPluginEditorHidden,
  isPluginEditorKeptAlive,
  planKeepAliveEviction,
  releasePluginEditorKeepAlive,
  resetPluginEditorKeepAlive,
  showPluginEditorKeepAlive,
  usePluginEditorKeepAliveStore,
  type KeepAliveItem,
} from "./pluginEditorKeepAlive";
import {
  planKeepAliveReconcile,
  planWorkspaceSwitchRelease,
} from "./pluginEditorKeepAliveReconcile";
import { usePluginEditorLeaveStore } from "./pluginEditorLeaveGuard";
import { registerPluginEditorSaveRequester } from "./pluginEditorSaveChannel";
import {
  clearPluginEditorSlot,
  resetPluginEditorSlotsForTest,
  setPluginEditorSlot,
} from "./pluginEditorSlotRegistry";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
vi.mock("../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));
vi.mock("../system-reminders", () => ({
  useSystemReminderStore: { getState: () => ({ upsert: vi.fn() }) },
}));

const MAX = 5;
const PLUGIN_ID = "com.example.draw";
const EDITOR_ID = "drawio";
const CANDIDATE = { pluginId: PLUGIN_ID, editorId: EDITOR_ID } as unknown as PluginEditorCandidate;
const PLUGIN_PATH = "/ws/diagram.drawio";
const OTHER_PATH = "/ws/notes.md";

function item(tabId: string, seq: number, extra: Partial<KeepAliveItem> = {}): KeepAliveItem {
  return { tabId, seq, visible: false, dirty: false, ...extra };
}

function pluginTab(path: string, dirty = false): FileEditorTab {
  return {
    ...newFileTab(path),
    loading: false,
    dirty,
    readOnly: true,
    pluginEditor: { pluginId: PLUGIN_ID, editorId: EDITOR_ID, instanceId: `inst:${path}` },
  };
}

const hiddenEverywhere = () => false;

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  resetPluginEditorSlotsForTest();
  resetPluginEditorKeepAlive();
  usePluginEditorLeaveStore.setState({ pending: null, saving: false });
});

describe("planKeepAliveEviction", () => {
  it("keeps everything while within the cap", () => {
    const items = [1, 2, 3, 4, 5].map((n) => item(`t${n}`, n));
    expect(planKeepAliveEviction(items, MAX)).toEqual({ evict: [], overBy: 0 });
  });

  it("recycles the least recently shown hidden instance first", () => {
    const items = [item("t1", 6), item("t2", 2), item("t3", 9), item("t4", 4), item("t5", 5)];
    items.push(item("t6", 1, { visible: true }));
    expect(planKeepAliveEviction(items, MAX)).toEqual({ evict: ["t2"], overBy: 0 });
  });

  it("skips dirty and visible instances and takes the next oldest", () => {
    const items = [
      item("old-dirty", 1, { dirty: true }),
      item("old-visible", 2, { visible: true }),
      item("next", 3),
      item("t4", 4),
      item("t5", 5),
      item("t6", 6),
    ];
    expect(planKeepAliveEviction(items, MAX)).toEqual({ evict: ["next"], overBy: 0 });
  });

  it("allows exceeding the cap when every candidate is dirty", () => {
    const items = [1, 2, 3, 4, 5, 6, 7].map((n) => item(`t${n}`, n, { dirty: true }));
    expect(planKeepAliveEviction(items, MAX)).toEqual({ evict: [], overBy: 2 });
  });
});

describe("planKeepAliveReconcile", () => {
  const base = { candidates: [CANDIDATE], loaded: true, isVisible: hiddenEverywhere, max: MAX };

  it("releases closed tabs and tabs no longer bound to a plugin", () => {
    const builtin = { ...pluginTab("/ws/b.drawio"), pluginEditor: null };
    const plan = planKeepAliveReconcile({
      ...base,
      entries: { "/ws/closed.drawio": 1, "/ws/b.drawio": 2, [PLUGIN_PATH]: 3 },
      tabs: [builtin, pluginTab(PLUGIN_PATH)],
    });
    expect(plan.release).toEqual(["/ws/closed.drawio", "/ws/b.drawio"]);
  });

  it("releases clean instances of an unavailable plugin but keeps dirty ones", () => {
    const plan = planKeepAliveReconcile({
      ...base,
      candidates: [],
      entries: { "/ws/clean.drawio": 1, "/ws/dirty.drawio": 2 },
      tabs: [pluginTab("/ws/clean.drawio"), pluginTab("/ws/dirty.drawio", true)],
    });
    expect(plan.release).toEqual(["/ws/clean.drawio"]);
    expect(plan.keptUnavailable).toEqual(["/ws/dirty.drawio"]);
  });

  it("does not treat a plugin as unavailable before candidates are loaded", () => {
    const plan = planKeepAliveReconcile({
      ...base,
      candidates: [],
      loaded: false,
      entries: { [PLUGIN_PATH]: 1 },
      tabs: [pluginTab(PLUGIN_PATH)],
    });
    expect(plan.release).toEqual([]);
  });

  it("reports how far over the cap it stays when the rest are dirty", () => {
    const paths = [1, 2, 3, 4, 5, 6].map((n) => `/ws/${n}.drawio`);
    const plan = planKeepAliveReconcile({
      ...base,
      entries: Object.fromEntries(paths.map((path, index) => [path, index])),
      tabs: paths.map((path) => pluginTab(path, true)),
    });
    expect(plan).toEqual({ release: [], keptUnavailable: [], overBy: 1 });
  });
});

describe("planWorkspaceSwitchRelease", () => {
  it("releases hidden clean instances and keeps visible or dirty ones", () => {
    const tabs = [
      pluginTab("/ws/a.drawio"),
      pluginTab("/ws/b.drawio", true),
      pluginTab("/ws/c.drawio"),
    ];
    const plan = planWorkspaceSwitchRelease(
      { "/ws/a.drawio": 1, "/ws/b.drawio": 2, "/ws/c.drawio": 3 },
      tabs,
      (tabId) => tabId === "/ws/c.drawio",
    );
    expect(plan).toEqual({ release: ["/ws/a.drawio"], keptDirty: ["/ws/b.drawio"] });
  });
});

describe("keep-alive registry", () => {
  it("hiding refreshes the order but never registers an unknown tab", () => {
    hidePluginEditorKeepAlive("unknown");
    expect(isPluginEditorKeptAlive("unknown")).toBe(false);
    showPluginEditorKeepAlive("a");
    showPluginEditorKeepAlive("b");
    hidePluginEditorKeepAlive("a");
    const { entries } = usePluginEditorKeepAliveStore.getState();
    expect(entries.a).toBeGreaterThan(entries.b);
    releasePluginEditorKeepAlive(["a"]);
    expect(isPluginEditorKeptAlive("a")).toBe(false);
  });

  it("a kept-alive tab is hidden exactly while it has no slot", () => {
    const slot = document.createElement("div");
    showPluginEditorKeepAlive(PLUGIN_PATH);
    expect(isPluginEditorHidden(PLUGIN_PATH)).toBe(true);
    setPluginEditorSlot(PLUGIN_PATH, slot);
    expect(isPluginEditorHidden(PLUGIN_PATH)).toBe(false);
    clearPluginEditorSlot(PLUGIN_PATH, document.createElement("div"));
    expect(isPluginEditorHidden(PLUGIN_PATH)).toBe(false);
    clearPluginEditorSlot(PLUGIN_PATH, slot);
    expect(isPluginEditorHidden(PLUGIN_PATH)).toBe(true);
  });
});

describe("leave guard, save channel and disk watch key off visibility", () => {
  function seed(dirty: boolean) {
    useEditorStore.setState({
      tabs: [pluginTab(PLUGIN_PATH, dirty), { ...newFileTab(OTHER_PATH), loading: false }],
      activeKey: PLUGIN_PATH,
      documentContentByPath: {},
    });
  }
  const pending = () => usePluginEditorLeaveStore.getState().pending;

  it("switching away from a dirty kept-alive tab only hides it", () => {
    seed(true);
    showPluginEditorKeepAlive(PLUGIN_PATH);
    useEditorStore.getState().setActive(OTHER_PATH);
    expect(useEditorStore.getState().activeKey).toBe(OTHER_PATH);
    expect(pending()).toBeNull();
  });

  it("closing a dirty kept-alive tab still asks first", () => {
    seed(true);
    showPluginEditorKeepAlive(PLUGIN_PATH);
    useEditorStore.getState().closeTab(PLUGIN_PATH);
    expect(pending()?.path).toBe(PLUGIN_PATH);
  });

  it("Ctrl+S is not pushed to a hidden instance, only to a visible one", async () => {
    seed(true);
    const requester = vi.fn();
    const off = registerPluginEditorSaveRequester(`inst:${PLUGIN_PATH}`, requester);
    showPluginEditorKeepAlive(PLUGIN_PATH);
    await useEditorStore.getState().save(PLUGIN_PATH);
    expect(requester).not.toHaveBeenCalled();
    setPluginEditorSlot(PLUGIN_PATH, document.createElement("div"));
    await useEditorStore.getState().save(PLUGIN_PATH);
    expect(requester).toHaveBeenCalledTimes(1);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
    off();
  });

  it("defers a disk reload for a hidden instance until it is shown again", async () => {
    let stat = { size: 1, modified_ms: 1 };
    invokeCmd.mockImplementation(async (cmd: string) => (cmd === CMD.FS_STAT ? stat : undefined));
    usePluginEditorReloadStore.setState({ nonceByPath: {} });
    const nonce = () => usePluginEditorReloadStore.getState().nonceByPath[PLUGIN_PATH] ?? 0;
    await recordPluginDocumentStamp(PLUGIN_PATH);
    showPluginEditorKeepAlive(PLUGIN_PATH);
    stat = { size: 2, modified_ms: 2 };
    await reloadChangedPluginEditors([pluginTab(PLUGIN_PATH)]);
    expect(nonce()).toBe(0);
    flushDeferredPluginReload(PLUGIN_PATH, false);
    expect(nonce()).toBe(1);
    flushDeferredPluginReload(PLUGIN_PATH, false);
    expect(nonce()).toBe(1);
    forgetPluginDocumentStamp(PLUGIN_PATH);
  });

  it("drops a deferred reload when the tab became dirty meanwhile", async () => {
    let stat = { size: 1, modified_ms: 1 };
    invokeCmd.mockImplementation(async (cmd: string) => (cmd === CMD.FS_STAT ? stat : undefined));
    usePluginEditorReloadStore.setState({ nonceByPath: {} });
    await recordPluginDocumentStamp(PLUGIN_PATH);
    showPluginEditorKeepAlive(PLUGIN_PATH);
    stat = { size: 3, modified_ms: 3 };
    await reloadChangedPluginEditors([pluginTab(PLUGIN_PATH)]);
    flushDeferredPluginReload(PLUGIN_PATH, true);
    expect(usePluginEditorReloadStore.getState().nonceByPath[PLUGIN_PATH] ?? 0).toBe(0);
    forgetPluginDocumentStamp(PLUGIN_PATH);
  });
});
