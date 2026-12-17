import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeCmd, openPluginWindow, openPluginEntry, refreshPluginStarterCards } = vi.hoisted(
  () => ({
    invokeCmd: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
    openPluginWindow: vi.fn<(request: unknown) => Promise<void>>(),
    openPluginEntry: vi.fn<(options: unknown) => Promise<string>>(),
    refreshPluginStarterCards: vi.fn<() => void>(),
  }),
);
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: (command: string, args?: unknown) => invokeCmd(command, args),
}));
vi.mock("../../../platform/pluginWindows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/pluginWindows")>()),
  openPluginWindow: (request: unknown) => openPluginWindow(request),
}));
vi.mock("../../plugin-window/pluginEntryLaunch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../plugin-window/pluginEntryLaunch")>()),
  openPluginEntry: (options: unknown) => openPluginEntry(options),
}));
vi.mock("./usePluginStarterCards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./usePluginStarterCards")>()),
  refreshPluginStarterCards: () => refreshPluginStarterCards(),
}));

import { CMD } from "../../../platform/commands";
import { CommandError } from "../../../platform/invoke";
import { usePluginSurfaceCatalogStore } from "../../plugin-pages/pluginSurfaceCatalogStore";
import type { AvailablePluginWorkspace } from "../../plugin-workspace/pluginWorkspaceCatalog";
import { usePluginWorkspaceStore } from "../../plugin-workspace/pluginWorkspaceStore";
import { useSystemReminderStore } from "../../system-reminders/systemReminderStore";
import {
  clickActionOf,
  handlePluginCardClick,
  invokeStarterCard,
  sendStarterCard,
} from "./pluginCardActions";
import { PLUGIN_CARD_NOTICE_ID_PREFIX, PLUGIN_STARTER_ERROR } from "./pluginCardConstants";
import { starterCard } from "./pluginCardTestFixtures";

const PLUGIN = "com.example.notes";
const NOTICE_ID = `${PLUGIN_CARD_NOTICE_ID_PREFIX}${PLUGIN}`;
const invokeCard = starterCard({ pluginId: PLUGIN, action: "invoke", declaredAction: "invoke" });
const sendCard = starterCard({
  pluginId: PLUGIN,
  action: "send",
  declaredAction: "send",
  canSend: true,
  prompt: "卡上的正文",
});

const reminderIds = () => useSystemReminderStore.getState().reminders.map((item) => item.id);
const commandError = (code: string) => new CommandError({ code, message: code, retryable: false });

beforeEach(() => {
  invokeCmd.mockReset();
  openPluginWindow.mockReset();
  openPluginEntry.mockReset();
  refreshPluginStarterCards.mockReset();
  useSystemReminderStore.setState({ reminders: [] });
  usePluginWorkspaceStore.setState({ available: [] });
});

describe("clickActionOf", () => {
  it("send 卡在这里没接发送、或宿主说不能发时按 fill 处理", () => {
    expect(clickActionOf(sendCard, false)).toBe("fill");
    expect(clickActionOf({ ...sendCard, canSend: false }, true)).toBe("fill");
    expect(clickActionOf(sendCard, true)).toBe("send");
    expect(clickActionOf(invokeCard, false)).toBe("invoke");
  });
});

describe("handlePluginCardClick", () => {
  it("fill：把正文交给 onPick，并调一次宿主命令记最近使用（失败不提示）", async () => {
    invokeCmd.mockRejectedValue(new Error("offline"));
    const onPick = vi.fn();
    const card = starterCard({ pluginId: PLUGIN, prompt: "正文" });
    handlePluginCardClick(card, { threadId: null, onPick });
    await vi.waitFor(() => expect(invokeCmd).toHaveBeenCalled());

    expect(onPick).toHaveBeenCalledWith("正文");
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STARTER_CARD_INVOKE, {
      pluginId: PLUGIN,
      cardId: card.cardId,
      locale: expect.any(String),
    });
    await Promise.resolve();
    expect(reminderIds()).toEqual([]);
  });

  it("send：没接 onSend 时只填入", () => {
    invokeCmd.mockResolvedValue({ opens: null, sendPrompt: null });
    const onPick = vi.fn();
    handlePluginCardClick(sendCard, { threadId: null, onPick });

    expect(onPick).toHaveBeenCalledWith(sendCard.prompt);
  });

  it("send：发宿主交回的正文，不填输入框", async () => {
    invokeCmd.mockResolvedValue({ opens: null, sendPrompt: "宿主交回的正文" });
    const onPick = vi.fn();
    const onSend = vi.fn();
    handlePluginCardClick(sendCard, { threadId: null, onPick, onSend });
    await vi.waitFor(() => expect(onSend).toHaveBeenCalled());

    expect(onSend).toHaveBeenCalledWith("宿主交回的正文", sendCard);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("invoke：调宿主命令，不填输入框", () => {
    invokeCmd.mockResolvedValue({ opens: null, sendPrompt: null });
    const onPick = vi.fn();
    handlePluginCardClick(invokeCard, { threadId: null, onPick });

    expect(onPick).not.toHaveBeenCalled();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STARTER_CARD_INVOKE, {
      pluginId: PLUGIN,
      cardId: invokeCard.cardId,
      locale: expect.any(String),
    });
  });
});

describe("sendStarterCard", () => {
  it("授权已收回：不发、提示，并重拉列表", async () => {
    invokeCmd.mockRejectedValue(commandError(PLUGIN_STARTER_ERROR.SEND_NOT_GRANTED));
    const onSend = vi.fn();
    await sendStarterCard(sendCard, onSend);

    expect(onSend).not.toHaveBeenCalled();
    expect(reminderIds()).toEqual([NOTICE_ID]);
    expect(refreshPluginStarterCards).toHaveBeenCalledTimes(1);
  });

  it("卡已失效：提示并重拉列表", async () => {
    invokeCmd.mockRejectedValue(commandError(PLUGIN_STARTER_ERROR.CARD_NOT_FOUND));
    await sendStarterCard(sendCard, vi.fn());

    expect(reminderIds()).toEqual([NOTICE_ID]);
    expect(refreshPluginStarterCards).toHaveBeenCalledTimes(1);
  });

  it("超时 / 插件出错：只提示，不重拉", async () => {
    invokeCmd.mockRejectedValue(commandError("PLUGIN_STARTER_INVOKE_TIMEOUT"));
    const onSend = vi.fn();
    await sendStarterCard(sendCard, onSend);

    expect(onSend).not.toHaveBeenCalled();
    expect(reminderIds()).toEqual([NOTICE_ID]);
    expect(refreshPluginStarterCards).not.toHaveBeenCalled();
  });

  it("复核还没回来时再点同一张不重复发", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    invokeCmd.mockReturnValue(new Promise((done) => (resolve = done)));
    const onSend = vi.fn();
    const first = sendStarterCard(sendCard, onSend);
    await sendStarterCard(sendCard, onSend);
    resolve({ opens: null, sendPrompt: "正文" });
    await first;

    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("宿主没交回正文：不发，提示失败", async () => {
    invokeCmd.mockResolvedValue({ opens: null, sendPrompt: null });
    const onSend = vi.fn();
    await sendStarterCard(sendCard, onSend);

    expect(onSend).not.toHaveBeenCalled();
    expect(reminderIds()).toEqual([NOTICE_ID]);
  });
});

describe("invokeStarterCard", () => {
  it("回执要开窗口就开窗口", async () => {
    invokeCmd.mockResolvedValue({ opens: { kind: "window", id: "float" }, sendPrompt: null });
    openPluginWindow.mockResolvedValue();
    await invokeStarterCard(invokeCard, null);

    expect(openPluginWindow).toHaveBeenCalledWith({
      plugin_id: PLUGIN,
      window_id: "float",
      user_activated: true,
    });
    expect(reminderIds()).toEqual([]);
  });

  it("回执要开工作区：按插件和工作区 id 找到定义再打开", async () => {
    const definition = { pluginId: PLUGIN, workspace: { id: "main" } } as AvailablePluginWorkspace;
    usePluginWorkspaceStore.setState({ available: [definition] });
    invokeCmd.mockResolvedValue({ opens: { kind: "workspace", id: "main" }, sendPrompt: null });
    openPluginEntry.mockResolvedValue("panel");
    await invokeStarterCard(invokeCard, "thread-1");

    expect(openPluginEntry).toHaveBeenCalledWith(expect.objectContaining({ definition }));
  });

  it("回执里的整页已经不在：提示打不开", async () => {
    usePluginSurfaceCatalogStore.setState({ catalog: { pages: [], profileItems: [] } });
    invokeCmd.mockResolvedValue({ opens: { kind: "page", id: "home" }, sendPrompt: null });
    await invokeStarterCard(invokeCard, null);

    expect(reminderIds()).toEqual([NOTICE_ID]);
  });

  it("宿主命令失败：提示打不开，同一插件只留一条", async () => {
    invokeCmd.mockRejectedValue(commandError("PLUGIN_STARTER_INVOKE_FAILED"));
    await invokeStarterCard(invokeCard, null);
    await invokeStarterCard(invokeCard, null);

    expect(reminderIds()).toEqual([NOTICE_ID]);
    expect(refreshPluginStarterCards).not.toHaveBeenCalled();
  });
});
