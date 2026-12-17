import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  invokeCmd,
  refreshPluginStarterCards,
  resolvePluginChip,
  insertPluginChip,
  composerForThread,
  pluginChipStub,
} = vi.hoisted(() => {
  const resolve = vi.fn<(request: unknown, threadId: string) => Promise<unknown>>();
  const insert = vi.fn<(target: unknown, chip: unknown) => void>();
  const composer = vi.fn<(threadId: string) => HTMLElement | null>();
  return {
    invokeCmd: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
    refreshPluginStarterCards: vi.fn<() => void>(),
    resolvePluginChip: resolve,
    insertPluginChip: insert,
    composerForThread: composer,
    // node 环境没有 DOM：包裹的解析、放入、找输入框换成可断言的桩。
    pluginChipStub: () => ({
      resolvePluginChip: (request: unknown, threadId: string) => resolve(request, threadId),
      insertPluginChip: (target: unknown, chip: unknown) => insert(target, chip),
      composerForThread: (threadId: string) => composer(threadId),
    }),
  };
});
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (command: string, args?: unknown) => invokeCmd(command, args),
}));
vi.mock("./usePluginStarterCards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./usePluginStarterCards")>()),
  refreshPluginStarterCards: () => refreshPluginStarterCards(),
}));
// chatChipTarget.ts 写的 `../../chat/plugin-chip` 解析到同一个文件，这一条一并替换。
vi.mock("../plugin-chip", () => pluginChipStub());

import type { PluginStarterInvokeResult } from "../../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../../platform/commands";
import { CommandError } from "../../../platform/invoke";
import { CHAT_CHIP_DRAFT_THREAD_ID } from "../../plugin-workspace/chatChip";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import { clickActionOf, handlePluginCardClick } from "./pluginCardActions";
import {
  PLUGIN_CARD_CHIP_BODY_KEY,
  PLUGIN_CARD_NOTICE_ID_PREFIX,
  PLUGIN_STARTER_INSERT_ACTION,
} from "./pluginCardConstants";
import { isInsertStarterCard, starterCardChipOf, starterInsertOf } from "./pluginCardChip";
import { starterCard } from "./pluginCardTestFixtures";

const PLUGIN = "com.example.notes";
const THREAD = "thread-1";
const NOTICE_ID = `${PLUGIN_CARD_NOTICE_ID_PREFIX}${PLUGIN}`;
const CHIP_ID = "weekly-report";
const CHIP = { pluginId: PLUGIN, chipId: CHIP_ID, label: "周报模板", attachments: [] };

const insertCard = starterCard({
  pluginId: PLUGIN,
  action: PLUGIN_STARTER_INSERT_ACTION,
  declaredAction: PLUGIN_STARTER_INSERT_ACTION,
  chip: CHIP_ID,
});
const invokeCard = starterCard({ pluginId: PLUGIN, action: "invoke", declaredAction: "invoke" });

const focus = vi.fn<() => void>();
/** node 环境没有 DOM：输入框只当不透明的引用，记一下有没有被聚焦。 */
const editable = { focus } as unknown as HTMLElement;
const reminders = () => useSystemReminderStore.getState().reminders;
const commandError = (code: string) => new CommandError({ code, message: code, retryable: false });

beforeEach(() => {
  invokeCmd.mockReset();
  refreshPluginStarterCards.mockReset();
  resolvePluginChip.mockReset();
  insertPluginChip.mockReset();
  composerForThread.mockReset();
  focus.mockReset();
  composerForThread.mockReturnValue(editable);
  resolvePluginChip.mockResolvedValue(CHIP);
  useSystemReminderStore.setState({ reminders: [] });
});

describe("insert 卡的类型守卫", () => {
  it("读卡上的 chip；没有 chip 的 insert 卡按 fill", () => {
    expect(starterCardChipOf(insertCard)).toBe(CHIP_ID);
    expect(isInsertStarterCard(insertCard)).toBe(true);
    expect(clickActionOf(insertCard, true)).toBe(PLUGIN_STARTER_INSERT_ACTION);
    const noChip = starterCard({ action: PLUGIN_STARTER_INSERT_ACTION, chip: null });
    expect(starterCardChipOf(noChip)).toBeNull();
    expect(isInsertStarterCard(noChip)).toBe(false);
  });

  it("读 invoke 回执里的 insert：只带非空的覆盖字段", () => {
    const result: PluginStarterInvokeResult = { opens: null, sendPrompt: null, insert: null };
    expect(starterInsertOf(result)).toBeNull();
    const bare = { chip: CHIP_ID, label: null, ref: null, text: null, files: null };
    expect(starterInsertOf({ ...result, insert: bare })).toEqual({ chip: CHIP_ID });
    const insert = { ...bare, label: "第 47 周", ref: "", files: ["payload/a.png"] };
    expect(starterInsertOf({ ...result, insert })).toEqual({
      chip: CHIP_ID,
      overrides: { label: "第 47 周", files: ["payload/a.png"] },
    });
  });
});

describe("点 insert 卡", () => {
  it("按卡上的 chip 解析并放进当前输入框，不调 invoke、不填不发，放好后聚焦", async () => {
    const onPick = vi.fn();
    const onSend = vi.fn();
    handlePluginCardClick(insertCard, { threadId: THREAD, onPick, onSend });
    await vi.waitFor(() => expect(insertPluginChip).toHaveBeenCalled());

    expect(resolvePluginChip).toHaveBeenCalledWith({ pluginId: PLUGIN, chipId: CHIP_ID }, THREAD);
    expect(insertPluginChip).toHaveBeenCalledWith({ threadId: THREAD, editable }, CHIP);
    expect(focus).toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(reminders()).toEqual([]);
  });

  it("新对话草稿：按草稿的 threadId 找输入框", async () => {
    handlePluginCardClick(insertCard, { threadId: null, onPick: vi.fn() });
    await vi.waitFor(() => expect(insertPluginChip).toHaveBeenCalled());
    expect(composerForThread).toHaveBeenCalledWith(CHAT_CHIP_DRAFT_THREAD_ID);
  });

  it("没有输入框：提示，不让宿主复制附件", async () => {
    composerForThread.mockReturnValue(null);
    handlePluginCardClick(insertCard, { threadId: THREAD, onPick: vi.fn() });
    await vi.waitFor(() => expect(reminders()).toHaveLength(1));

    expect(resolvePluginChip).not.toHaveBeenCalled();
    expect(reminders()[0]?.id).toBe(NOTICE_ID);
  });

  it("插件已停用：用插件卡提示，并重拉列表", async () => {
    resolvePluginChip.mockRejectedValue(
      commandError(PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_PLUGIN_DISABLED),
    );
    handlePluginCardClick(insertCard, { threadId: THREAD, onPick: vi.fn() });
    await vi.waitFor(() => expect(reminders()).toHaveLength(1));

    expect(reminders()[0]?.id).toBe(NOTICE_ID);
    expect(refreshPluginStarterCards).toHaveBeenCalled();
    expect(insertPluginChip).not.toHaveBeenCalled();
  });

  it("资源无效、太大：提示但不重拉列表", async () => {
    resolvePluginChip.mockRejectedValue(
      commandError(PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_TOO_LARGE),
    );
    handlePluginCardClick(insertCard, { threadId: THREAD, onPick: vi.fn() });
    await vi.waitFor(() => expect(reminders()).toHaveLength(1));

    expect(refreshPluginStarterCards).not.toHaveBeenCalled();
    const tooLarge = PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_TOO_LARGE;
    expect(PLUGIN_CARD_CHIP_BODY_KEY[tooLarge]).toBeTruthy();
  });
});

describe("invoke 卡回执带 insert", () => {
  it("把 label / ref / text / files 当 overrides 放进输入框，不打开界面", async () => {
    const insert = { chip: CHIP_ID, label: "第 47 周", ref: "week-47", text: "按模板写" };
    invokeCmd.mockResolvedValue({
      opens: { kind: "workspace", id: "main" },
      sendPrompt: null,
      insert,
    });
    handlePluginCardClick(invokeCard, { threadId: THREAD, onPick: vi.fn() });
    await vi.waitFor(() => expect(insertPluginChip).toHaveBeenCalled());

    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STARTER_CARD_INVOKE, {
      pluginId: PLUGIN,
      cardId: invokeCard.cardId,
      locale: expect.any(String),
    });
    expect(resolvePluginChip).toHaveBeenCalledWith(
      {
        pluginId: PLUGIN,
        chipId: CHIP_ID,
        overrides: { label: "第 47 周", ref: "week-47", text: "按模板写" },
      },
      THREAD,
    );
    expect(insertPluginChip).toHaveBeenCalledWith({ threadId: THREAD, editable }, CHIP);
    expect(reminders()).toEqual([]);
  });

  it("回执里的包裹未声明：提示并重拉列表", async () => {
    invokeCmd.mockResolvedValue({ opens: null, sendPrompt: null, insert: { chip: "gone" } });
    resolvePluginChip.mockRejectedValue(
      commandError(PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED),
    );
    handlePluginCardClick(invokeCard, { threadId: THREAD, onPick: vi.fn() });
    await vi.waitFor(() => expect(reminders()).toHaveLength(1));

    expect(refreshPluginStarterCards).toHaveBeenCalled();
  });
});
