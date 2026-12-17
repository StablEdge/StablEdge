import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  label: "plugin-window-1-1",
  onFocusChanged: vi.fn(),
  isFocused: vi.fn(),
  invokeCmd: vi.fn(),
  nextId: 0,
  channels: new Map<string, (payload: unknown) => void>(),
}));

vi.mock("./log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("./windowIdentity", () => ({ currentWindowLabel: () => mocks.label }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: mocks.onFocusChanged,
    isFocused: mocks.isFocused,
  }),
}));
vi.mock("./invoke", () => ({
  invokeCmd: mocks.invokeCmd,
  Channel: class {
    onmessage: (payload: unknown) => void;
    constructor(onmessage: (payload: unknown) => void) {
      this.onmessage = onmessage;
    }
    toJSON() {
      return "__CHANNEL__:0";
    }
  },
}));

import { CMD } from "./commands";
import { PLUGIN_WINDOW_BLUR_EVENT, PLUGIN_WINDOW_FOCUS_EVENT } from "./pluginWindowListen";
import { subscribeWindowFocus } from "./windowFocus";

type ListenArgs = { event: string; channel: string };

function listenCalls(): string[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.PLUGIN_WINDOW_LISTEN)
    .map(([, args]) => (args as ListenArgs).event);
}

function unlistenIds(): number[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.PLUGIN_WINDOW_UNLISTEN)
    .map(([, args]) => (args as { id: number }).id);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.label = "plugin-window-1-1";
  mocks.nextId = 0;
  mocks.onFocusChanged.mockResolvedValue(vi.fn());
  mocks.isFocused.mockResolvedValue(true);
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.PLUGIN_WINDOW_LISTEN) {
      mocks.nextId += 1;
      return mocks.nextId;
    }
    return null;
  });
});

describe("插件窗口的焦点订阅", () => {
  it("只订阅本窗口 tauri://focus / blur，不调 onFocusChanged / isFocused，并能全部释放", async () => {
    const listener = vi.fn();
    const onInitial = vi.fn();
    const unlisten = await subscribeWindowFocus(listener, onInitial);

    expect(mocks.onFocusChanged).not.toHaveBeenCalled();
    expect(mocks.isFocused).not.toHaveBeenCalled();
    expect(listenCalls()).toEqual([PLUGIN_WINDOW_FOCUS_EVENT, PLUGIN_WINDOW_BLUR_EVENT]);
    expect(onInitial).toHaveBeenCalledOnce();
    expect(listener).not.toHaveBeenCalled();

    unlisten();
    expect(unlistenIds().sort()).toEqual([1, 2]);
  });

  it("blur 订阅被拒时释放已订阅的 focus，返回空释放函数", async () => {
    mocks.invokeCmd.mockImplementation(async (cmd: string, args: ListenArgs) => {
      if (cmd !== CMD.PLUGIN_WINDOW_LISTEN) return null;
      if (args.event === PLUGIN_WINDOW_BLUR_EVENT) throw new Error("denied");
      return 1;
    });
    const listener = vi.fn();
    const unlisten = await subscribeWindowFocus(listener);
    expect(unlistenIds()).toEqual([1]);
    expect(listener).not.toHaveBeenCalled();
    expect(() => unlisten()).not.toThrow();
  });

  it("主窗口仍走原生 onFocusChanged / isFocused", async () => {
    mocks.label = "main";
    const listener = vi.fn();
    await subscribeWindowFocus(listener);
    expect(mocks.onFocusChanged).toHaveBeenCalledOnce();
    expect(mocks.isFocused).toHaveBeenCalledOnce();
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
    expect(listener).toHaveBeenLastCalledWith(true);
  });
});
