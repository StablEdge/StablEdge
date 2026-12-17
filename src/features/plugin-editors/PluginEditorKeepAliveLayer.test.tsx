import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceStateResponse } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";
import {
  PLUGIN_EDITOR_KEEP_ALIVE_MAX,
  PLUGIN_EDITOR_PANE_ATTR,
  PLUGIN_EDITOR_PANE_VISIBLE_ATTR,
} from "./pluginEditorConstants";
import { isPluginEditorKeptAlive, resetPluginEditorKeepAlive } from "./pluginEditorKeepAlive";
import { PluginEditorKeepAliveLayer } from "./PluginEditorKeepAliveLayer";
import { PluginEditorSlot } from "./PluginEditorSlot";
import { resetPluginEditorSlotsForTest } from "./pluginEditorSlotRegistry";
import { ensurePluginEditorCandidates, usePluginEditorCandidates } from "./pluginEditorStore";

const PLUGIN_ID = "com.example.draw";
const EDITOR_ID = "drawio";
const SESSION = {
  plugin_id: PLUGIN_ID,
  editor_id: EDITOR_ID,
  workspace_id: "main",
  nonce: "nonce-1",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  bridge_version: "1.0",
  title: "Draw.io",
  mode: "readwrite",
  document: { blob_id: "b1", media_type: "text/plain", byte_size: 3, src: "/secure/x" },
  display_name: "diagram.drawio",
  expires_at: Math.floor(Date.now() / 1000) + 600,
};
const CANDIDATE = {
  pluginId: PLUGIN_ID,
  editorId: EDITOR_ID,
  title: "Draw.io",
  extensions: ["drawio"],
  mode: "readwrite",
  definition: { pluginId: PLUGIN_ID, capabilities: ["ui.workspace"], i18n: null },
} as unknown as PluginEditorCandidate;
/** 槽位的模拟矩形：非零才算「显示中」。 */
const SLOT_RECT = { left: 10, top: 20, width: 400, height: 300, x: 10, y: 20 };
const A = "D:/ws/a.drawio";
const B = "D:/ws/b.drawio";

const { invokeCmd, closePluginWorkspace } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  closePluginWorkspace: vi.fn(),
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd,
  isTauriRuntime: () => false,
  CommandError: { is: () => false },
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  closePluginWorkspace,
  listPluginRecords: vi.fn(async () => []),
  getPluginWorkspaceValue: vi.fn(),
  setPluginWorkspaceValue: vi.fn(),
  deletePluginWorkspaceValue: vi.fn(),
  getPluginWorkspaceStorageUsage: vi.fn(),
  listPluginWorkspaceBlobs: vi.fn(),
  resolvePluginWorkspaceBlob: vi.fn(),
  fetchPluginI18nMessages: vi.fn(async () => ({ locale: "zh-CN", messages: {} })),
}));
vi.mock("../../platform/listen", () => ({
  listenPluginLifecycleEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../platform/pluginIdentity", () => ({
  readPluginHostIdentity: vi.fn(async () => null),
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({ theme: "light" }),
}));

const instanceOf = (path: string) => `inst:${path}`;
const pathOf = (n: number) => `D:/ws/${n}.drawio`;

function pluginTab(path: string): FileEditorTab {
  return {
    ...newFileTab(path),
    loading: false,
    readOnly: true,
    pluginEditor: { pluginId: PLUGIN_ID, editorId: EDITOR_ID, instanceId: null },
  };
}

function seedTabs(paths: readonly string[]) {
  useEditorStore.setState({ tabs: paths.map(pluginTab), documentContentByPath: {} });
}

function updateTab(path: string, patch: Partial<FileEditorTab>) {
  act(() => {
    useEditorStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === path && isFileTab(t) ? { ...t, ...patch } : t)),
    }));
  });
}

/** 模拟编辑器各分屏：只给 `shown` 里的标签渲染占位槽，与 EditorBody 一致。 */
function Harness({ shown }: { shown: readonly string[] }) {
  const tabs = useEditorStore((s) => s.tabs);
  return (
    <>
      <PluginEditorKeepAliveLayer />
      {tabs
        .filter((tab): tab is FileEditorTab => isFileTab(tab) && shown.includes(tab.id))
        .map((tab) => (
          <PluginEditorSlot key={tab.id} tab={tab} />
        ))}
    </>
  );
}

const paneOf = (path: string) =>
  document.querySelector<HTMLElement>(`[${PLUGIN_EDITOR_PANE_ATTR}="${path}"]`);
const frameOf = (path: string) => paneOf(path)?.querySelector("iframe") ?? null;
const openCount = (path: string) =>
  invokeCmd.mock.calls.filter(
    ([cmd, args]) => cmd === CMD.PLUGIN_EDITOR_OPEN && args?.request?.path === path,
  ).length;

async function waitForFrame(path: string): Promise<HTMLIFrameElement> {
  return waitFor(() => {
    const frame = frameOf(path);
    if (!frame) throw new Error(`no iframe for ${path}`);
    return frame;
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  invokeCmd.mockImplementation(async (cmd: string, args?: { request?: { path: string } }) => {
    if (cmd === CMD.PLUGIN_EDITOR_OPEN) {
      const path = args?.request?.path ?? "";
      return { ...SESSION, instance_id: instanceOf(path) };
    }
    if (cmd === CMD.FS_STAT) return { size: 1, modified_ms: 1 };
    return undefined;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    SLOT_RECT as unknown as DOMRect,
  );
  resetPluginEditorSlotsForTest();
  resetPluginEditorKeepAlive();
  useWorkspaceStore.setState({ state: null });
  // 先让首次异步刷新（mock 列表为空）落定，再预置候选，否则刷新会把候选覆盖成空。
  ensurePluginEditorCandidates();
  await new Promise((resolve) => setTimeout(resolve, 0));
  usePluginEditorCandidates.setState({ candidates: [CANDIDATE], loaded: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PluginEditorKeepAliveLayer", () => {
  it("switching away and back shows the very same iframe and session", async () => {
    seedTabs([A, B]);
    const view = render(<Harness shown={[A]} />);
    const frame = await waitForFrame(A);
    const parent = frame.parentElement;

    view.rerender(<Harness shown={[B]} />);
    await waitForFrame(B);
    expect(frame.isConnected).toBe(true);

    view.rerender(<Harness shown={[A]} />);
    expect(frameOf(A)).toBe(frame);
    expect(frame.parentElement).toBe(parent);
    expect(openCount(A)).toBe(1);
    expect(closePluginWorkspace).not.toHaveBeenCalled();
  });

  it("hidden panes are inert, aria-hidden and keep their iframe out of the tab order", async () => {
    seedTabs([A]);
    const view = render(<Harness shown={[A]} />);
    const frame = await waitForFrame(A);
    const pane = paneOf(A);
    expect(pane?.getAttribute(PLUGIN_EDITOR_PANE_VISIBLE_ATTR)).toBe("true");
    expect(pane?.hasAttribute("inert")).toBe(false);
    expect(frame.hasAttribute("tabindex")).toBe(false);

    view.rerender(<Harness shown={[]} />);
    expect(pane?.getAttribute(PLUGIN_EDITOR_PANE_VISIBLE_ATTR)).toBe("false");
    expect(pane?.hasAttribute("inert")).toBe(true);
    expect(pane?.getAttribute("aria-hidden")).toBe("true");
    expect(pane?.style.display).toBe("none");
    expect(frame.getAttribute("tabindex")).toBe("-1");

    view.rerender(<Harness shown={[A]} />);
    expect(frame.hasAttribute("tabindex")).toBe(false);
  });

  it("closing the tab destroys the instance and its session", async () => {
    seedTabs([A]);
    render(<Harness shown={[A]} />);
    await waitForFrame(A);
    act(() => {
      useEditorStore.setState({ tabs: [] });
    });
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(A)));
    expect(paneOf(A)).toBeNull();
    expect(isPluginEditorKeptAlive(A)).toBe(false);
  });

  it("switching the tab to the built-in editor destroys the instance", async () => {
    seedTabs([A, B]);
    const view = render(<Harness shown={[A]} />);
    await waitForFrame(A);
    view.rerender(<Harness shown={[B]} />);
    updateTab(A, { pluginEditor: null });
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(A)));
    expect(isPluginEditorKeptAlive(A)).toBe(false);
  });

  it("recycles the least recently shown clean instance over the cap", async () => {
    const paths = Array.from({ length: PLUGIN_EDITOR_KEEP_ALIVE_MAX + 1 }, (_, i) => pathOf(i));
    seedTabs(paths);
    const view = render(<Harness shown={[paths[0]]} />);
    for (const path of paths) {
      view.rerender(<Harness shown={[path]} />);
      await waitForFrame(path);
    }
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(paths[0])));
    expect(closePluginWorkspace).toHaveBeenCalledTimes(1);
    expect(isPluginEditorKeptAlive(paths[0])).toBe(false);
  });

  it("never recycles a dirty instance and takes the next oldest instead", async () => {
    const paths = Array.from({ length: PLUGIN_EDITOR_KEEP_ALIVE_MAX + 1 }, (_, i) => pathOf(i));
    seedTabs(paths);
    const view = render(<Harness shown={[paths[0]]} />);
    await waitForFrame(paths[0]);
    updateTab(paths[0], { dirty: true });
    for (const path of paths.slice(1)) {
      view.rerender(<Harness shown={[path]} />);
      await waitForFrame(path);
    }
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(paths[1])));
    expect(closePluginWorkspace).not.toHaveBeenCalledWith(instanceOf(paths[0]));
    expect(frameOf(paths[0])?.isConnected).toBe(true);
  });

  it("disabling the plugin destroys clean hidden instances and keeps dirty ones", async () => {
    seedTabs([A, B]);
    const view = render(<Harness shown={[A]} />);
    await waitForFrame(A);
    view.rerender(<Harness shown={[B]} />);
    await waitForFrame(B);
    updateTab(B, { dirty: true });
    view.rerender(<Harness shown={[]} />);

    act(() => {
      usePluginEditorCandidates.setState({ candidates: [], loaded: true });
    });
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(A)));
    expect(closePluginWorkspace).not.toHaveBeenCalledWith(instanceOf(B));
    expect(isPluginEditorKeptAlive(B)).toBe(true);
    expect(frameOf(B)?.isConnected).toBe(true);
  });

  it("switching project recycles hidden clean instances only", async () => {
    const workspace = (uuid: string) =>
      ({ active_workspace: { uuid } }) as unknown as WorkspaceStateResponse;
    useWorkspaceStore.setState({ state: workspace("w1") });
    seedTabs([A, B]);
    const view = render(<Harness shown={[A]} />);
    await waitForFrame(A);
    view.rerender(<Harness shown={[B]} />);
    await waitForFrame(B);

    act(() => {
      useWorkspaceStore.setState({ state: workspace("w2") });
    });
    await waitFor(() => expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(A)));
    expect(closePluginWorkspace).not.toHaveBeenCalledWith(instanceOf(B));
  });

  it("unmounting the layer (account switch remount) destroys every instance", async () => {
    seedTabs([A, B]);
    const view = render(<Harness shown={[A]} />);
    await waitForFrame(A);
    view.rerender(<Harness shown={[B]} />);
    await waitForFrame(B);
    view.unmount();
    expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(A));
    expect(closePluginWorkspace).toHaveBeenCalledWith(instanceOf(B));
    expect(isPluginEditorKeptAlive(A)).toBe(false);
  });
});
