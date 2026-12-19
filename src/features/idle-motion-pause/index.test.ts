// @vitest-environment jsdom
/**
 * 空闲暂停装饰动画的开关逻辑：空闲 / 不可见 / 失焦任一成立就在 <html> 上挂暂停属性，
 * 全部消失立刻撤掉；非 Linux 零副作用；卸载后不再写属性。样式规则另见 idleMotionPause.css.test.ts。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type FocusListener = (focused: boolean) => void;

const mocks = vi.hoisted(() => ({
  isLinuxHost: vi.fn(() => true),
  subscribeWindowFocus: vi.fn<(listener: (focused: boolean) => void) => Promise<() => void>>(),
}));
vi.mock("../../platform/hostPlatform", () => ({ isLinuxHost: mocks.isLinuxHost }));
vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: mocks.subscribeWindowFocus,
}));
vi.mock("./idleMotionPause.css", () => ({}));

import { IDLE_MOTION_ATTR, IDLE_MOTION_IDLE_MS, IDLE_MOTION_PAUSED } from "./constants";
import { installIdleMotionPause } from "./index";

const SECOND_MS = 1_000;

let focusListener: FocusListener | undefined;
let resolveFocus: ((unsubscribe: () => void) => void) | undefined;
let rejectFocus: ((error: Error) => void) | undefined;
let visibility: DocumentVisibilityState = "visible";
const unsubscribeFocus = vi.fn();
const uninstalls: Array<() => void> = [];

function install(): () => void {
  const uninstall = installIdleMotionPause();
  uninstalls.push(uninstall);
  return uninstall;
}

function paused(): boolean {
  return document.documentElement.getAttribute(IDLE_MOTION_ATTR) === IDLE_MOTION_PAUSED;
}

function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

/** 照真实实现的顺序：先报订阅时的现状，再交回退订函数。 */
async function settleFocus(initial: boolean): Promise<void> {
  focusListener?.(initial);
  resolveFocus?.(unsubscribeFocus);
  await flushMicrotasks();
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.isLinuxHost.mockReset().mockReturnValue(true);
  mocks.subscribeWindowFocus.mockReset().mockImplementation((listener) => {
    focusListener = listener;
    return new Promise<() => void>((resolve, reject) => {
      resolveFocus = resolve;
      rejectFocus = reject;
    });
  });
  unsubscribeFocus.mockReset();
  focusListener = undefined;
  resolveFocus = undefined;
  rejectFocus = undefined;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
});

afterEach(() => {
  for (const uninstall of uninstalls.splice(0)) uninstall();
  Reflect.deleteProperty(document, "visibilityState");
  document.documentElement.removeAttribute(IDLE_MOTION_ATTR);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("installIdleMotionPause：空闲", () => {
  it("60 秒没有输入才暂停，59 秒时还没有", () => {
    install();
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(59 * SECOND_MS);
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(SECOND_MS);
    expect(paused()).toBe(true);
  });

  it("暂停后来一次 pointermove 立刻恢复，再空闲 60 秒又暂停", () => {
    install();
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
    window.dispatchEvent(new Event("pointermove"));
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS - 1);
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(paused()).toBe(true);
  });

  it("暂停后来一次 keydown（从页面元素冒上来，捕获阶段拿到）同样恢复", () => {
    install();
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
  });

  it("不断有输入就一直不暂停，定时器不随事件数量增长", () => {
    install();
    for (let second = 0; second < 150; second += 1) {
      vi.advanceTimersByTime(SECOND_MS);
      window.dispatchEvent(new Event("wheel"));
      expect(paused()).toBe(false);
    }
    for (let i = 0; i < 100; i += 1) window.dispatchEvent(new Event("pointermove"));
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
    expect(paused()).toBe(false);
  });

  it("坐标不变的 pointermove（WebKitGTK 画面变化后补发的合成事件）不算输入，一动就恢复", () => {
    install();
    const move = (x: number, y: number) =>
      window.dispatchEvent(new MouseEvent("pointermove", { screenX: x, screenY: y }));
    move(100, 200);
    for (let second = 0; second < 60; second += 1) {
      vi.advanceTimersByTime(SECOND_MS);
      move(100, 200);
    }
    expect(paused()).toBe(true);
    move(101, 200);
    expect(paused()).toBe(false);
  });

  it("进入空闲后不留定时器，等下一次输入再起", () => {
    install();
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("touchstart"));
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("installIdleMotionPause：页面可见性", () => {
  it("变为不可见立刻暂停；变回可见但已空闲仍暂停，来一次输入后恢复", () => {
    install();
    setVisibility("hidden");
    expect(paused()).toBe(true);
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    setVisibility("visible");
    expect(paused()).toBe(true);
    window.dispatchEvent(new Event("pointerdown"));
    expect(paused()).toBe(false);
  });

  it("不可见时间不足 60 秒、变回可见时立刻恢复", () => {
    install();
    setVisibility("hidden");
    vi.advanceTimersByTime(10 * SECOND_MS);
    setVisibility("visible");
    expect(paused()).toBe(false);
  });

  it("装载时页面就不可见，立刻暂停", () => {
    visibility = "hidden";
    install();
    expect(paused()).toBe(true);
  });
});

describe("installIdleMotionPause：原生窗口焦点", () => {
  it("订阅结果回来前按有焦点算", () => {
    install();
    expect(mocks.subscribeWindowFocus).toHaveBeenCalledTimes(1);
    expect(paused()).toBe(false);
  });

  it("报失焦立刻暂停，失焦期间来输入也不恢复，报有焦点后恢复", async () => {
    install();
    await settleFocus(true);
    expect(paused()).toBe(false);
    focusListener?.(false);
    expect(paused()).toBe(true);
    window.dispatchEvent(new Event("pointermove"));
    expect(paused()).toBe(true);
    focusListener?.(true);
    expect(paused()).toBe(false);
  });

  it("订阅时窗口就不在前台，按失焦暂停", async () => {
    install();
    await settleFocus(false);
    expect(paused()).toBe(true);
  });

  it("订阅失败按有焦点算，不抛未处理的拒绝", async () => {
    install();
    rejectFocus?.(new Error("focus subscribe failed"));
    await flushMicrotasks();
    expect(paused()).toBe(false);
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
  });
});

describe("installIdleMotionPause：非 Linux", () => {
  it("不写属性、不挂监听、不订阅焦点，过多久都不暂停", () => {
    mocks.isLinuxHost.mockReturnValue(false);
    const windowListen = vi.spyOn(window, "addEventListener");
    const documentListen = vi.spyOn(document, "addEventListener");
    const uninstall = install();
    expect(windowListen).not.toHaveBeenCalled();
    expect(documentListen).not.toHaveBeenCalled();
    expect(mocks.subscribeWindowFocus).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    setVisibility("hidden");
    vi.advanceTimersByTime(10 * IDLE_MOTION_IDLE_MS);
    expect(document.documentElement.hasAttribute(IDLE_MOTION_ATTR)).toBe(false);
    expect(() => uninstall()).not.toThrow();
  });
});

describe("installIdleMotionPause：卸载", () => {
  it("删掉属性，之后输入、走时间、焦点变化都不再写属性", async () => {
    const uninstall = install();
    await settleFocus(true);
    vi.advanceTimersByTime(IDLE_MOTION_IDLE_MS);
    expect(paused()).toBe(true);
    uninstall();
    expect(document.documentElement.hasAttribute(IDLE_MOTION_ATTR)).toBe(false);
    expect(unsubscribeFocus).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    window.dispatchEvent(new Event("pointermove"));
    setVisibility("hidden");
    focusListener?.(false);
    vi.advanceTimersByTime(10 * IDLE_MOTION_IDLE_MS);
    expect(document.documentElement.hasAttribute(IDLE_MOTION_ATTR)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("未空闲时卸载清掉定时器", () => {
    const uninstall = install();
    expect(vi.getTimerCount()).toBe(1);
    uninstall();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("焦点订阅还没回来就卸载，回来后立刻退订且不写属性", async () => {
    const uninstall = install();
    uninstall();
    expect(unsubscribeFocus).not.toHaveBeenCalled();
    await settleFocus(false);
    expect(unsubscribeFocus).toHaveBeenCalledTimes(1);
    expect(document.documentElement.hasAttribute(IDLE_MOTION_ATTR)).toBe(false);
  });
});
