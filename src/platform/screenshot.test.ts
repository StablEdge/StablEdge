import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  listenHostEventInWindow: vi.fn(),
  label: "main",
  windows: true,
  linux: false,
  channels: [] as Array<{ onmessage: (payload: unknown) => void; toJSON: () => string }>,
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
vi.mock("./listen", () => ({ listenHostEventInWindow: mocks.listenHostEventInWindow }));
vi.mock("./events", () => ({ EVENT: { HOST: { SCREENSHOT_EVENT: "screenshot_event" } } }));
vi.mock("./windowIdentity", () => ({ currentWindowLabel: () => mocks.label }));
vi.mock("./hostPlatform", () => ({
  isWindowsHost: () => mocks.windows,
  isLinuxHost: () => mocks.linux,
}));
vi.mock("./accountScope", () => ({
  requireAccountScopeToken: () => ({ generation: 3, token: "scope-token" }),
}));

import { CMD } from "./commands";
import {
  isScreenshotOverlayWindow,
  isScreenshotOwnOverlay,
  isScreenshotSupported,
  listenScreenshotEvent,
  resetScreenshotForTest,
  screenshotOverlayBootstrap,
  screenshotOverlayCommit,
  screenshotOverlayFrame,
  screenshotResultTake,
  screenshotSettingsSet,
  type ScreenshotEvent,
} from "./screenshot";

const OVERLAY_LABEL = "screenshot-overlay-0123456789abcdef-0";
const ACTIVE: ScreenshotEvent = { kind: "overlay_active", session_id: "s1", monitor_index: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.channels.length = 0;
  mocks.label = "main";
  mocks.windows = true;
  mocks.linux = false;
  resetScreenshotForTest();
});

describe("screenshot 平台层", () => {
  it("Windows 与 Linux 支持、只有 Windows 用自己的覆盖层；框选窗口按完整前缀认", () => {
    expect(isScreenshotSupported()).toBe(true);
    expect(isScreenshotOwnOverlay()).toBe(true);
    mocks.windows = false;
    expect(isScreenshotSupported()).toBe(false);
    mocks.linux = true;
    expect(isScreenshotSupported()).toBe(true);
    expect(isScreenshotOwnOverlay()).toBe(false);

    expect(isScreenshotOverlayWindow()).toBe(false);
    mocks.label = OVERLAY_LABEL;
    expect(isScreenshotOverlayWindow()).toBe(true);
    mocks.label = "screenshot-overlay-";
    expect(isScreenshotOverlayWindow()).toBe(false);
  });

  it("改设置带上账号作用域令牌", async () => {
    mocks.invokeCmd.mockResolvedValue({ hotkey: "Alt+A" });
    await screenshotSettingsSet({ auto_send: true });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.SCREENSHOT_SETTINGS_SET, {
      patch: { auto_send: true },
      scopeToken: { generation: 3, token: "scope-token" },
    });
  });

  it("原始字节响应（ArrayBuffer / 数字数组）一律归一成 Uint8Array", async () => {
    mocks.invokeCmd.mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer);
    const taken = await screenshotResultTake("s1");
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.SCREENSHOT_RESULT_TAKE, { sessionId: "s1" });
    expect(taken).toBeInstanceOf(Uint8Array);
    expect(Array.from(taken)).toEqual([1, 2, 3]);

    mocks.invokeCmd.mockResolvedValueOnce([4, 5]);
    const frame = await screenshotOverlayFrame();
    expect(frame).toBeInstanceOf(Uint8Array);
    expect(Array.from(frame)).toEqual([4, 5]);
  });

  it("提交时请求体就是 PNG 字节本身", async () => {
    mocks.invokeCmd.mockResolvedValue(null);
    const png = new Uint8Array([0x89, 0x50]);
    await screenshotOverlayCommit(png);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.SCREENSHOT_OVERLAY_COMMIT, png);
  });

  it("应用界面只听发给本窗口的事件，交给 handler 的是 payload", async () => {
    const unlisten = vi.fn();
    mocks.listenHostEventInWindow.mockResolvedValue(unlisten);
    const handler = vi.fn();
    await expect(listenScreenshotEvent(handler)).resolves.toBe(unlisten);

    const [name, wrapped] = mocks.listenHostEventInWindow.mock.calls[0];
    expect(name).toBe("screenshot_event");
    const ended: ScreenshotEvent = {
      kind: "ended",
      session_id: "s1",
      outcome: "cancelled",
      code: null,
    };
    wrapped({ event: name, id: 1, payload: ended });
    expect(handler).toHaveBeenCalledWith(ended);
  });

  it("框选窗口经 bootstrap 交出的通道收 overlay_active，退订后不再收到", async () => {
    mocks.label = OVERLAY_LABEL;
    mocks.invokeCmd.mockResolvedValue({ session_id: "s1", monitor_index: 0 });
    const handler = vi.fn();
    const unlisten = await listenScreenshotEvent(handler);
    await screenshotOverlayBootstrap();

    expect(mocks.listenHostEventInWindow).not.toHaveBeenCalled();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.SCREENSHOT_OVERLAY_BOOTSTRAP, {
      channel: "__CHANNEL__:0",
    });
    mocks.channels[0].onmessage(ACTIVE);
    expect(handler).toHaveBeenCalledWith(ACTIVE);

    unlisten();
    mocks.channels[0].onmessage(ACTIVE);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
