import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorBody } from "../../components/editor/EditorBody";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab, type FileEditorTab } from "../../stores/editorTabs";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", () => ({
  invokeCmd,
  CommandError: { is: () => false },
}));
// EditorBody 里插件标签只放占位槽，iframe 住在保活层（见 PluginEditorKeepAliveLayer.test）。
vi.mock("./PluginEditorSlot", () => ({
  PluginEditorSlot: ({ tab }: { tab: FileEditorTab }) => (
    <div data-testid="plugin-editor-body">{tab.pluginEditor?.pluginId}</div>
  ),
}));

const PATH = "/ws/diagram.drawio";

function renderBody(tab: FileEditorTab) {
  render(
    <EditorBody
      tab={tab}
      preview={false}
      threadId={null}
      onChange={() => undefined}
      onSave={() => undefined}
      onSelectionCharsChange={() => undefined}
    />,
  );
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useEditorStore.setState({ tabs: [], activeKey: null, documentContentByPath: {} });
});

describe("EditorBody plugin editor branch", () => {
  it("renders the plugin body instead of the unsupported hint", () => {
    const tab: FileEditorTab = {
      ...newFileTab("/ws/photo.tif"),
      loading: false,
      pluginEditor: { pluginId: "com.example.draw", editorId: "drawio", instanceId: null },
    };
    renderBody(tab);
    expect(screen.getByTestId("plugin-editor-body").textContent).toBe("com.example.draw");
  });

  it("keeps the built-in body for tabs without a plugin binding", () => {
    renderBody({ ...newFileTab("/ws/photo.tif"), loading: false });
    expect(screen.queryByTestId("plugin-editor-body")).toBeNull();
  });
});

describe("editor store plugin tabs", () => {
  it("opens one tab per file and never reads the document through FS_*", () => {
    const store = useEditorStore.getState();
    store.openPluginEditor(PATH, "com.example.draw", "drawio");
    store.openPluginEditor(PATH, "com.example.draw", "drawio");
    const tabs = useEditorStore.getState().tabs.filter((t) => t.id === PATH);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({
      pluginEditor: { pluginId: "com.example.draw", editorId: "drawio", instanceId: null },
      readOnly: true,
      loading: false,
    });
    expect(useEditorStore.getState().activeKey).toBe(PATH);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("save skips plugin tabs so FS_WRITE_TEXT can never blank the file", async () => {
    const store = useEditorStore.getState();
    store.openPluginEditor(PATH, "com.example.draw", "drawio");
    // 即便有人把只读放开、塞了缓冲区，保存也必须分流走开。
    useEditorStore.setState((s) => ({
      tabs: s.tabs.map((t) => (t.id === PATH ? { ...t, readOnly: false, dirty: true } : t)),
      documentContentByPath: { [PATH]: "" },
    }));
    await useEditorStore.getState().save(PATH);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("binds the instance id and drops the binding when switching to the built-in editor", async () => {
    const store = useEditorStore.getState();
    store.openPluginEditor(PATH, "com.example.draw", "drawio");
    store.bindPluginEditorInstance(PATH, "instance-1");
    expect(useEditorStore.getState().tabs.find((t) => t.id === PATH)).toMatchObject({
      pluginEditor: { instanceId: "instance-1" },
    });
    await useEditorStore.getState().openWithBuiltinEditor(PATH);
    const tab = useEditorStore.getState().tabs.find((t) => t.id === PATH) as FileEditorTab;
    expect(tab.pluginEditor).toBeNull();
    expect(invokeCmd).toHaveBeenCalled();
  });

  it("reload from disk leaves plugin tabs alone", async () => {
    const store = useEditorStore.getState();
    store.openPluginEditor(PATH, "com.example.draw", "drawio");
    await useEditorStore.getState().reloadFromDisk(PATH);
    await useEditorStore.getState().reloadOpenFromDisk();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
