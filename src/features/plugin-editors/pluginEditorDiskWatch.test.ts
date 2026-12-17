import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { newFileTab, type EditorTab } from "../../stores/editorTabs";
import {
  forgetPluginDocumentStamp,
  recordPluginDocumentStamp,
  reloadChangedPluginEditors,
  usePluginEditorReloadStore,
} from "./pluginEditorDiskWatch";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
vi.mock("../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));

const PATH = "/ws/a.drawio";
let stat = { size: 10, modified_ms: 1 };

function pluginTab(dirty = false): EditorTab {
  return {
    ...newFileTab(PATH),
    loading: false,
    dirty,
    pluginEditor: { pluginId: "p", editorId: "e", instanceId: "i" },
  };
}

const nonce = () => usePluginEditorReloadStore.getState().nonceByPath[PATH] ?? 0;

beforeEach(async () => {
  stat = { size: 10, modified_ms: 1 };
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string) => (cmd === CMD.FS_STAT ? stat : undefined));
  usePluginEditorReloadStore.setState({ nonceByPath: {} });
  forgetPluginDocumentStamp(PATH);
  await recordPluginDocumentStamp(PATH);
});

describe("external changes reload plugin editor sessions", () => {
  it("bumps the reload nonce when the file changed on disk", async () => {
    stat = { size: 12, modified_ms: 2 };
    await reloadChangedPluginEditors([pluginTab()]);
    expect(nonce()).toBe(1);
  });

  it("does nothing when the fingerprint is unchanged", async () => {
    await reloadChangedPluginEditors([pluginTab()]);
    expect(nonce()).toBe(0);
  });

  it("keeps unsaved plugin edits instead of reloading over them", async () => {
    stat = { size: 12, modified_ms: 2 };
    await reloadChangedPluginEditors([pluginTab(true)]);
    expect(nonce()).toBe(0);
  });

  it("ignores tabs whose session is not open (no fingerprint)", async () => {
    forgetPluginDocumentStamp(PATH);
    stat = { size: 12, modified_ms: 2 };
    await reloadChangedPluginEditors([pluginTab()]);
    expect(nonce()).toBe(0);
  });
});
