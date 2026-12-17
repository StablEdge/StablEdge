import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import {
  registerPluginEditorSaveRequester,
  requestPluginEditorSaveAndWait,
  settlePluginEditorSave,
} from "./pluginEditorSaveChannel";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));

const PATH = "/ws/diagram.drawio";

function seed(instanceId: string | null) {
  const tab = {
    ...newFileTab(PATH),
    loading: false,
    dirty: true,
    readOnly: true,
    pluginEditor: { pluginId: "com.example.draw", editorId: "drawio", instanceId },
  };
  useEditorStore.setState({ tabs: [tab], activeKey: PATH, documentContentByPath: {} });
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
});

/**
 * Ctrl+S 分发路径：Monaco / 工具栏的 onSave 都调 `store.save(path)`；插件标签由
 * `forwardPluginEditorSave` 经保存通道转给已登记的实例（向 iframe 推 editor.save_requested）。
 */
describe("save() for plugin editor tabs", () => {
  it("hands the save to the plugin instead of writing text through the host", async () => {
    seed("instance-1");
    const requester = vi.fn();
    const unregister = registerPluginEditorSaveRequester("instance-1", requester);

    await useEditorStore.getState().save(PATH);

    expect(requester).toHaveBeenCalledTimes(1);
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
    unregister();
  });

  it("does nothing while the plugin session is not bound yet", async () => {
    seed(null);
    const requester = vi.fn();
    const unregister = registerPluginEditorSaveRequester("instance-1", requester);

    await useEditorStore.getState().save(PATH);

    expect(requester).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
    unregister();
  });

  it("stops forwarding after the editor body unregisters", async () => {
    seed("instance-1");
    const requester = vi.fn();
    registerPluginEditorSaveRequester("instance-1", requester)();

    await useEditorStore.getState().save(PATH);

    expect(requester).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("routes only to the instance bound to the saved tab", async () => {
    seed("instance-2");
    const other = vi.fn();
    const mine = vi.fn();
    const offOther = registerPluginEditorSaveRequester("instance-1", other);
    const offMine = registerPluginEditorSaveRequester("instance-2", mine);

    await useEditorStore.getState().save(PATH);

    expect(mine).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    offOther();
    offMine();
  });
});

describe("requestPluginEditorSaveAndWait", () => {
  it("resolves with the bridge result", async () => {
    const requester = vi.fn(() => settlePluginEditorSave("instance-1", true));
    const off = registerPluginEditorSaveRequester("instance-1", requester);

    await expect(requestPluginEditorSaveAndWait("instance-1", 1000)).resolves.toBe(true);
    expect(requester).toHaveBeenCalledTimes(1);
    off();
  });

  it("fails fast when no instance is registered and times out when the plugin is silent", async () => {
    await expect(requestPluginEditorSaveAndWait("missing", 1000)).resolves.toBe(false);
    vi.useFakeTimers();
    const off = registerPluginEditorSaveRequester("instance-1", vi.fn());
    const result = requestPluginEditorSaveAndWait("instance-1", 1000);
    vi.advanceTimersByTime(1000);
    await expect(result).resolves.toBe(false);
    vi.useRealTimers();
    off();
  });
});
