import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  channels: [] as Array<{ onmessage: (payload: unknown) => void; toJSON: () => string }>,
}));

vi.mock("./log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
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
import type { Event, UnlistenFn } from "./listen";
import {
  listenViaPluginWindow,
  type PluginWindowEvent,
  type PluginWindowUnlisten,
} from "./pluginWindowListen";

const SUBSCRIPTION_ID = 11;
const EVENT_NAME = "system_theme_changed";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels.length = 0;
  mocks.invokeCmd.mockResolvedValue(SUBSCRIPTION_ID);
});

describe("pluginWindowListen 就地声明的事件形状（断开与 listen.ts 的循环）", () => {
  it("与 Tauri Event / UnlistenFn 结构一致，可互相赋值", () => {
    expectTypeOf<PluginWindowEvent<string>>().toExtend<Event<string>>();
    expectTypeOf<PluginWindowUnlisten>().toEqualTypeOf<UnlistenFn>();
  });

  it("Channel 推回的 payload 包成 { event, id, payload } 交给 handler，退订只发一次", async () => {
    const handler = vi.fn();
    const unlisten = await listenViaPluginWindow<string>(EVENT_NAME, handler);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_WINDOW_LISTEN, {
      event: EVENT_NAME,
      channel: "__CHANNEL__:0",
    });
    mocks.channels[0].onmessage("dark");
    expect(handler).toHaveBeenCalledWith({
      event: EVENT_NAME,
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
});
