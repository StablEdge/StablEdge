import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  label: "main",
  listen: vi.fn(),
  windowListen: vi.fn(),
  webviewListen: vi.fn(),
  invokeCmd: vi.fn(),
  channels: [] as Array<{ onmessage: (payload: unknown) => void; toJSON: () => string }>,
}));

vi.mock("./log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./windowIdentity", () => ({ currentWindowLabel: () => mocks.label }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: mocks.windowListen }),
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ listen: mocks.webviewListen }),
}));
vi.mock("./invoke", () => ({
  invokeCmd: mocks.invokeCmd,
  Channel: class {
    onmessage: (payload: unknown) => void;
    readonly index: number;
    constructor(onmessage: (payload: unknown) => void) {
      this.onmessage = onmessage;
      this.index = mocks.channels.length;
      mocks.channels.push(this);
    }
    toJSON() {
      return `__CHANNEL__:${this.index}`;
    }
  },
}));

import { CMD } from "./commands";
import { EVENT } from "./events";
import { listenHostEvent, listenHostEventInWindow, listenUiEvent } from "./listen";

const PLUGIN_WINDOW = "plugin-window-1-1";
const SUBSCRIPTION_ID = 7;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels.length = 0;
  mocks.label = "main";
  mocks.listen.mockResolvedValue(vi.fn());
  mocks.windowListen.mockResolvedValue(vi.fn());
  mocks.invokeCmd.mockResolvedValue(SUBSCRIPTION_ID);
});

describe("插件窗口经宿主白名单订阅", () => {
  it("插件窗口走 plugin_window_listen，不碰 event 插件，payload 经 Channel 回调", async () => {
    mocks.label = PLUGIN_WINDOW;
    const handler = vi.fn();
    const unlisten = await listenHostEvent(EVENT.HOST.SYSTEM_THEME_CHANGED, handler);

    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WINDOW_LISTEN, {
      event: EVENT.HOST.SYSTEM_THEME_CHANGED,
      channel: "__CHANNEL__:0",
    });
    mocks.channels[0].onmessage("dark");
    expect(handler).toHaveBeenCalledWith({
      event: EVENT.HOST.SYSTEM_THEME_CHANGED,
      id: SUBSCRIPTION_ID,
      payload: "dark",
    });

    unlisten();
    unlisten();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WINDOW_UNLISTEN, {
      id: SUBSCRIPTION_ID,
    });
    expect(mocks.invokeCmd).toHaveBeenCalledTimes(2);
    mocks.channels[0].onmessage("light");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("按窗口订阅的入口在插件窗口里同样走宿主命令", async () => {
    mocks.label = PLUGIN_WINDOW;
    await listenHostEventInWindow(EVENT.HOST.PLUGIN_SURFACE_MESSAGE, vi.fn());
    expect(mocks.windowListen).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(
      CMD.PLUGIN_WINDOW_LISTEN,
      expect.objectContaining({ event: EVENT.HOST.PLUGIN_SURFACE_MESSAGE }),
    );
  });

  it("宿主拒绝白名单外事件时原样 reject，调用方 .catch 可接住", async () => {
    mocks.label = PLUGIN_WINDOW;
    const denied = { code: "PLUGIN_WINDOW_COMMAND_DENIED", message: "denied", retryable: false };
    mocks.invokeCmd.mockRejectedValueOnce(denied);
    await expect(listenUiEvent(EVENT.UI.AUTH_LOGOUT, vi.fn())).rejects.toBe(denied);
    expect(mocks.listen).not.toHaveBeenCalled();
  });

  it("主窗口与工作区窗口仍用原生 listen，不调宿主命令", async () => {
    for (const label of ["main", "workspace-1-2"]) {
      mocks.label = label;
      await listenHostEvent(EVENT.HOST.SYSTEM_THEME_CHANGED, vi.fn());
      await listenHostEventInWindow(EVENT.HOST.PLUGIN_SURFACE_MESSAGE, vi.fn());
    }
    expect(mocks.listen).toHaveBeenCalledTimes(2);
    expect(mocks.windowListen).toHaveBeenCalledTimes(2);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });
});
