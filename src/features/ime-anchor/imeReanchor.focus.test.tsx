/**
 * 重锚的触发时机：以渲染进程的焦点事件为准，按帧推进；宿主焦点事件只作兜底。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IME_REANCHOR_GAP_FRAMES, IME_REANCHOR_TRIGGER_FRAMES } from "./constants";
import {
  createManualFrames,
  createNativeFocus,
  elapse,
  elapseFrames,
  elapseGap,
  elapseTrigger,
  makeTextarea,
  pageFocus,
  timerFrames,
} from "./imeAnchorTestUtils";
import { installImeReanchorGuard, type ImeReanchorGuardOptions } from "./imeReanchor";
import { isImeReanchoring } from "./reanchorFlag";

/** 远超任何固定等待（旧实现 200ms + 60ms）的时长：证明 blur 不靠毫秒触发。 */
const LONG_WAIT_MS = 1_000;
/** 一次完整重锚（等触发帧 + 间隔）的帧数。 */
const SESSION_FRAMES = IME_REANCHOR_TRIGGER_FRAMES + IME_REANCHOR_GAP_FRAMES;

let uninstall: (() => void) | null = null;

function install(opts: Partial<ImeReanchorGuardOptions> = {}) {
  uninstall = installImeReanchorGuard({ win: window, frame: timerFrames, ...opts });
}

/** 让 `focusSource` 的 Promise 落地，宿主焦点回调接上。 */
async function settleSubscription() {
  await act(async () => {});
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

function fireVisibilityChange() {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("window focus 触发", () => {
  it("页面获焦后按帧而不是按毫秒动手：不推帧就不 blur，推一帧才 blur", () => {
    const frames = createManualFrames();
    install({ frame: frames.schedule });
    const el = makeTextarea();
    pageFocus();
    elapse(LONG_WAIT_MS);
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
    frames.flush();
    expect(document.activeElement).not.toBe(el);
    expect(isImeReanchoring()).toBe(true);
    for (let i = 0; i < IME_REANCHOR_GAP_FRAMES; i += 1) frames.flush();
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
  });

  it("页面获焦走完整条重锚：先 blur，隔够帧再还原光标", () => {
    install();
    const el = makeTextarea();
    el.setSelectionRange(2, 2);
    pageFocus();
    elapseTrigger();
    expect(document.activeElement).not.toBe(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
    expect([el.selectionStart, el.selectionEnd]).toEqual([2, 2]);
  });

  it("元素之间的 focus 事件不算页面获焦", () => {
    install();
    const other = makeTextarea("其它");
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    act(() => other.focus());
    act(() => el.focus());
    elapseFrames(SESSION_FRAMES);
    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(el);
  });
});

describe("visibilitychange 触发", () => {
  it("变为可见且页面有焦点时重锚", () => {
    install({ hasFocus: () => true });
    const el = makeTextarea();
    setVisibility("visible");
    fireVisibilityChange();
    elapseTrigger();
    expect(document.activeElement).not.toBe(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
  });

  it("页面没有焦点或仍不可见时不重锚", () => {
    let focused = false;
    install({ hasFocus: () => focused });
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    setVisibility("visible");
    fireVisibilityChange();
    focused = true;
    setVisibility("hidden");
    fireVisibilityChange();
    elapseFrames(SESSION_FRAMES);
    expect(blur).not.toHaveBeenCalled();
  });
});

describe("宿主焦点兜底", () => {
  it("DOM 路径在途时宿主报 true → false → true 不重复重锚", async () => {
    const native = createNativeFocus();
    install({ focusSource: native.source });
    await settleSubscription();
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    pageFocus();
    native.emit(true);
    native.emit(false);
    native.emit(true);
    elapseFrames(SESSION_FRAMES * 2);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(el);
  });

  it("没有 window focus 时，true → false → true 在前一次重锚收尾后再补一次", async () => {
    const native = createNativeFocus();
    install({ focusSource: native.source, hasFocus: () => true });
    await settleSubscription();
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    native.emit(true);
    elapseTrigger();
    expect(blur).toHaveBeenCalledTimes(1);
    native.emit(false);
    native.emit(true);
    elapseFrames(SESSION_FRAMES * 2);
    expect(blur).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
  });

  it("同一触发帧内连报的 true → false → true 合并成一次", async () => {
    const native = createNativeFocus();
    install({ focusSource: native.source, hasFocus: () => true });
    await settleSubscription();
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    native.emit(true);
    native.emit(false);
    native.emit(true);
    elapseFrames(SESSION_FRAMES * 2);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(el);
  });

  it("页面还没拿到焦点时宿主 true 不动手，等之后的 window focus", async () => {
    const native = createNativeFocus();
    let focused = false;
    install({ focusSource: native.source, hasFocus: () => focused });
    await settleSubscription();
    const el = makeTextarea();
    const blur = vi.spyOn(el, "blur");
    native.emit(true);
    elapseFrames(SESSION_FRAMES);
    expect(blur).not.toHaveBeenCalled();
    focused = true;
    pageFocus();
    elapseTrigger();
    expect(blur).toHaveBeenCalledTimes(1);
    elapseGap();
    expect(document.activeElement).toBe(el);
  });
});
