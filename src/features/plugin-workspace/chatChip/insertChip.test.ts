import { beforeEach, describe, expect, it, vi } from "vitest";

const { resolvePluginChip, insertPluginChip, composerForThread } = vi.hoisted(() => ({
  resolvePluginChip: vi.fn<(request: unknown, threadId: string) => Promise<unknown>>(),
  insertPluginChip: vi.fn<(target: unknown, chip: unknown) => void>(),
  composerForThread: vi.fn<(threadId: string) => HTMLElement | null>(),
}));
// node 环境没有 DOM：把包裹的解析、放入、找输入框换成可断言的桩。
vi.mock("../../chat/plugin-chip", () => ({
  resolvePluginChip: (request: unknown, threadId: string) => resolvePluginChip(request, threadId),
  insertPluginChip: (target: unknown, chip: unknown) => insertPluginChip(target, chip),
  composerForThread: (threadId: string) => composerForThread(threadId),
}));

import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { CommandError } from "../../../platform/invoke";
import { useChatStore } from "../../../stores/chatStore";
import { usePluginActivationStore } from "../pluginActivationStore";
import { usePluginWorkspaceStore, type PluginWorkspaceState } from "../pluginWorkspaceStore";
import { CHAT_CHIP_DRAFT_THREAD_ID, CHAT_CHIP_INSERTED_RESULT } from "./constants";
import { insertChatChipFromBridge, type ChatChipBridgeCall } from "./insertChip";

const PLUGIN = "com.example.notes";
const PANEL_INSTANCE = "panel-instance";
const PANEL_LEAF = "plugin:leaf-1";
const FOCUSED_THREAD = "thread-focused";
const ANCHORED_THREAD = "thread-anchored";
const CHIP = { pluginId: PLUGIN, chipId: "weekly-report", label: "Week 47", attachments: [] };

const call = (over: Partial<ChatChipBridgeCall> = {}): ChatChipBridgeCall => ({
  pluginId: PLUGIN,
  instanceId: PANEL_INSTANCE,
  params: { chip: "weekly-report", user_activated: true },
  userActivated: true,
  ...over,
});

const commandError = (code: string) => new CommandError({ code, message: code, retryable: false });

/** 侧栏里有一个本插件的面板块，锚在 `anchor` 上。 */
function mountPanel(anchor: string): void {
  const sessions = {
    [PANEL_LEAF]: { session: { instance_id: PANEL_INSTANCE, plugin_id: PLUGIN } },
  } as unknown as PluginWorkspaceState["sessions"];
  usePluginWorkspaceStore.setState({ sessions });
  usePluginActivationStore.setState({ surfaceAnchors: { [PANEL_LEAF]: anchor } });
}

/** 两栏：聚焦栏开着 FOCUSED_THREAD，另一栏开着 `otherThread`。 */
function openPanes(otherThread: string | null): void {
  useChatStore.setState({
    activeThreadId: FOCUSED_THREAD,
    focusedChatGroupId: "g-focused",
    chatGroups: [
      { id: "g-focused", tabIds: [FOCUSED_THREAD], activeId: FOCUSED_THREAD },
      { id: "g-other", tabIds: otherThread ? [otherThread] : [], activeId: otherThread },
    ],
  });
}

/** node 环境没有 DOM：输入框只当不透明的引用传来传去。 */
const editable = { focus: vi.fn() } as unknown as HTMLElement;

beforeEach(() => {
  resolvePluginChip.mockReset();
  insertPluginChip.mockReset();
  composerForThread.mockReset();
  composerForThread.mockReturnValue(editable);
  resolvePluginChip.mockResolvedValue(CHIP);
  usePluginWorkspaceStore.setState({ sessions: {} as PluginWorkspaceState["sessions"] });
  usePluginActivationStore.setState({ surfaceAnchors: {} });
  openPanes(null);
});

describe("insertChatChipFromBridge", () => {
  it("没有用户手势：拒绝，不调宿主、不放入", async () => {
    await expect(insertChatChipFromBridge(call({ userActivated: false }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    expect(resolvePluginChip).not.toHaveBeenCalled();
    expect(insertPluginChip).not.toHaveBeenCalled();
  });

  it("落点没有输入框：报 NO_COMPOSER，不让宿主复制附件", async () => {
    composerForThread.mockReturnValue(null);
    await expect(insertChatChipFromBridge(call())).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NO_COMPOSER,
    });
    expect(resolvePluginChip).not.toHaveBeenCalled();
  });

  it("面板锚定的对话开在另一栏：放进那一栏，身份取宿主上下文，overrides 照传", async () => {
    mountPanel(ANCHORED_THREAD);
    openPanes(ANCHORED_THREAD);
    const params = {
      chip: "weekly-report",
      label: "Week 47",
      ref: "week-47",
      files: ["payload/a.png"],
      plugin_id: "spoofed",
      user_activated: true,
    };
    await expect(insertChatChipFromBridge(call({ params }))).resolves.toEqual(
      CHAT_CHIP_INSERTED_RESULT,
    );
    expect(resolvePluginChip).toHaveBeenCalledWith(
      {
        pluginId: PLUGIN,
        chipId: "weekly-report",
        overrides: { label: "Week 47", ref: "week-47", files: ["payload/a.png"] },
      },
      ANCHORED_THREAD,
    );
    expect(insertPluginChip).toHaveBeenCalledWith({ threadId: ANCHORED_THREAD, editable }, CHIP);
  });

  it("锚定的对话没开着、或不是侧栏面板：放进聚焦栏", async () => {
    mountPanel(ANCHORED_THREAD);
    await insertChatChipFromBridge(call());
    await insertChatChipFromBridge(call({ instanceId: null }));
    expect(resolvePluginChip).toHaveBeenNthCalledWith(
      1,
      { pluginId: PLUGIN, chipId: "weekly-report" },
      FOCUSED_THREAD,
    );
    expect(resolvePluginChip).toHaveBeenNthCalledWith(2, expect.anything(), FOCUSED_THREAD);
  });

  it("聚焦栏是新对话草稿：按草稿的 threadId 放入", async () => {
    useChatStore.setState({ activeThreadId: null });
    await insertChatChipFromBridge(call());
    expect(composerForThread).toHaveBeenCalledWith(CHAT_CHIP_DRAFT_THREAD_ID);
  });

  it("宿主拒绝：包裹自己的错误码透传，其余报请求失败", async () => {
    resolvePluginChip.mockRejectedValueOnce(
      commandError(PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED),
    );
    await expect(insertChatChipFromBridge(call())).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED,
    });
    resolvePluginChip.mockRejectedValueOnce(
      commandError(PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED),
    );
    await expect(insertChatChipFromBridge(call())).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED,
    });
    resolvePluginChip.mockRejectedValueOnce(commandError("SOME_INTERNAL_ERROR"));
    await expect(insertChatChipFromBridge(call())).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_REQUEST_FAILED,
    });
    expect(insertPluginChip).not.toHaveBeenCalled();
  });

  it("宿主复制附件期间输入框没了：报 NO_COMPOSER", async () => {
    composerForThread.mockReturnValueOnce(editable).mockReturnValueOnce(null);
    await expect(insertChatChipFromBridge(call())).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NO_COMPOSER,
    });
    expect(insertPluginChip).not.toHaveBeenCalled();
  });

  it("参数不合法：chip 缺失、files 不是字符串数组", async () => {
    await expect(insertChatChipFromBridge(call({ params: {} }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
    await expect(
      insertChatChipFromBridge(call({ params: { chip: "weekly-report", files: [1] } })),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
    expect(resolvePluginChip).not.toHaveBeenCalled();
  });
});
