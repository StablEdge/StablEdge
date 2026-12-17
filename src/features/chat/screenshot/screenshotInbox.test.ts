import { afterEach, describe, expect, it, vi } from "vitest";
import { SCREENSHOT_INBOX_TTL_MS } from "./constants";
import {
  enqueueScreenshot,
  flushScreenshotInbox,
  registerScreenshotTarget,
  resetScreenshotInboxForTest,
  type IncomingScreenshot,
} from "./screenshotInbox";

function shot(receivedAt: number): IncomingScreenshot {
  return { bytes: new Uint8Array([1]), autoSend: false, receivedAt };
}

function target(available: boolean, focusAt: number) {
  const deliver = vi.fn<(shot: IncomingScreenshot) => void>();
  return { isAvailable: () => available, lastFocusAt: () => focusAt, deliver };
}

afterEach(() => resetScreenshotInboxForTest());

describe("screenshotInbox", () => {
  it("交给可见且最近聚焦的输入框", () => {
    const older = target(true, 10);
    const newer = target(true, 20);
    const hidden = target(false, 30);
    registerScreenshotTarget(older);
    registerScreenshotTarget(newer);
    registerScreenshotTarget(hidden);
    enqueueScreenshot(shot(100));
    expect(newer.deliver).toHaveBeenCalledTimes(1);
    expect(older.deliver).not.toHaveBeenCalled();
    expect(hidden.deliver).not.toHaveBeenCalled();
  });

  it("没有输入框时先存着，登记后补交", () => {
    enqueueScreenshot(shot(Date.now()));
    const late = target(true, 0);
    registerScreenshotTarget(late);
    expect(late.deliver).toHaveBeenCalledTimes(1);
  });

  it("过期的结果丢弃", () => {
    enqueueScreenshot(shot(0));
    const late = target(true, 0);
    registerScreenshotTarget(late);
    flushScreenshotInbox(SCREENSHOT_INBOX_TTL_MS + 1);
    expect(late.deliver).not.toHaveBeenCalled();
  });

  it("注销后不再收", () => {
    const only = target(true, 0);
    const unregister = registerScreenshotTarget(only);
    unregister();
    enqueueScreenshot(shot(Date.now()));
    expect(only.deliver).not.toHaveBeenCalled();
  });
});
