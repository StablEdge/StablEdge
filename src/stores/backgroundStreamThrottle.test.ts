// @vitest-environment jsdom
/**
 * 后台流节流的装配（Q-286 1c）：装上后积压的对话通知在窗口变可见、页面卸载前、账号冻结前立刻发出；
 * 卸载后回到同步通知、保存间隔回到默认。单测默认不装，本文件自己装卸。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { create } from "zustand";
import { clearAccountScopeToken, resetAccountScopeForTest } from "../platform/accountScope";
import {
  installBackgroundStreamThrottle,
  uninstallBackgroundStreamThrottle,
} from "./backgroundStreamThrottle";
import { holdChatNotify, isChatNotifyHoldEnabled, withNotifyHold } from "./chatNotifyHold";

const store = create<{ n: number }>()(withNotifyHold(() => ({ n: 0 })));

function setVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { value, configurable: true });
}

const heldBump = () => holdChatNotify(() => store.setState((s) => ({ n: s.n + 1 })));

type Counter = { n: number };
let listener: Mock<(state: Counter, previous: Counter) => void>;
let unsubscribe: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
  installBackgroundStreamThrottle();
  listener = vi.fn<(state: Counter, previous: Counter) => void>();
  unsubscribe = store.subscribe(listener);
});

afterEach(() => {
  unsubscribe();
  uninstallBackgroundStreamThrottle();
  resetAccountScopeForTest();
  setVisibility("visible");
  vi.useRealTimers();
});

describe("installBackgroundStreamThrottle", () => {
  it("装上即打开暂缓，重复装只装一次，卸载后关闭", () => {
    expect(isChatNotifyHoldEnabled()).toBe(true);
    const again = installBackgroundStreamThrottle();
    again();
    expect(isChatNotifyHoldEnabled()).toBe(false);
  });

  it("窗口变可见时发出积压；变隐藏时不发", () => {
    heldBump();
    setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(listener).not.toHaveBeenCalled();
    setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each(["pagehide", "beforeunload"])("%s 前发出积压", (type) => {
    heldBump();
    window.dispatchEvent(new Event(type));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("账号冻结（退出 / 换号）前发出积压", () => {
    heldBump();
    clearAccountScopeToken();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("卸载时发出积压，之后的 hold 照常同步通知", () => {
    heldBump();
    uninstallBackgroundStreamThrottle();
    expect(listener).toHaveBeenCalledTimes(1);
    heldBump();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
