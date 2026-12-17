/**
 * blur → focus 间隔内的用户输入与焦点变化：不丢字、不抢焦点、该提交的 onBlur 照常提交。
 */
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const imeTrace = vi.hoisted(() => vi.fn());
vi.mock("./imeTrace", () => ({ imeTrace }));

import {
  IME_KEY_CLASS,
  IME_PROCESS_KEY_CODE,
  IME_REANCHOR_GAP_FALLBACK_MS,
  IME_REANCHOR_OUTCOME,
  type ImeKeyClass,
  type ImeReanchorOutcome,
} from "./constants";
import {
  createManualFrames,
  elapse,
  elapseGap,
  elapseTrigger,
  makeTextarea,
  pageBlur,
  pageFocus,
  timerFrames,
} from "./imeAnchorTestUtils";
import { installImeReanchorGuard, type ImeReanchorGuardOptions } from "./imeReanchor";
import { isImeReanchoring } from "./reanchorFlag";

let uninstall: (() => void) | null = null;

function install(opts: Partial<ImeReanchorGuardOptions> = {}) {
  uninstall = installImeReanchorGuard({ win: window, frame: timerFrames, ...opts });
}

/** 页面获焦并走到 blur 之后：现在正处在间隔里。 */
function enterGap(el: HTMLElement) {
  pageFocus();
  elapseTrigger();
  expect(document.activeElement).not.toBe(el);
  expect(isImeReanchoring()).toBe(true);
}

function expectOutcome(outcome: ImeReanchorOutcome, keyInGap: ImeKeyClass | null = null) {
  expect(imeTrace).toHaveBeenCalledWith(
    "reanchored",
    expect.objectContaining({ outcome, keyInGap }),
  );
}

/** 元素自己的 blur 监听（非冒泡），对应各处「失焦即提交」。 */
function watchBlur(el: HTMLElement) {
  const onBlur = vi.fn();
  el.addEventListener("blur", onBlur);
  return onBlur;
}

beforeEach(() => {
  vi.useFakeTimers();
  imeTrace.mockClear();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("间隔内按键", () => {
  it("可打印按键：同步还回焦点，不 preventDefault，后续监听看到的焦点已是输入框", () => {
    install();
    const el = makeTextarea();
    enterGap(el);
    const seen: Array<{ active: Element | null; prevented: boolean }> = [];
    const onKey = (event: KeyboardEvent) => {
      seen.push({ active: document.activeElement, prevented: event.defaultPrevented });
    };
    document.addEventListener("keydown", onKey);
    const notCancelled = fireEvent.keyDown(document.body, { key: "n" });
    document.removeEventListener("keydown", onKey);
    expect(notCancelled).toBe(true);
    expect(seen).toEqual([{ active: el, prevented: false }]);
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
    expectOutcome(IME_REANCHOR_OUTCOME.KEY, IME_KEY_CLASS.PRINTABLE);
  });

  it("输入法按键：还回焦点并记为组字中，紧接着的切回推迟到组字结束", () => {
    install();
    const el = makeTextarea();
    enterGap(el);
    fireEvent.keyDown(document.body, { key: "Process", keyCode: IME_PROCESS_KEY_CODE });
    expect(document.activeElement).toBe(el);
    expectOutcome(IME_REANCHOR_OUTCOME.KEY, IME_KEY_CLASS.IME);
    pageFocus();
    elapseTrigger();
    expect(document.activeElement).toBe(el);
    fireEvent.compositionEnd(el);
    elapseTrigger();
    expect(document.activeElement).not.toBe(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
  });
});

describe("间隔内焦点真的离开", () => {
  it("应用代码把焦点移到别的输入框：不抢回，原输入框的 onBlur 恰好一次", () => {
    install();
    const other = makeTextarea("其它");
    const el = makeTextarea();
    const onBlur = watchBlur(el);
    enterGap(el);
    act(() => other.focus());
    elapseGap();
    expect(document.activeElement).toBe(other);
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(isImeReanchoring()).toBe(false);
    expectOutcome(IME_REANCHOR_OUTCOME.FOCUS_MOVED);
  });

  it("用户按下指针：不抢回，补发的 blur 让 onBlur 恰好一次", () => {
    install();
    const el = makeTextarea();
    const onBlur = watchBlur(el);
    enterGap(el);
    fireEvent.pointerDown(document.body);
    elapseGap();
    expect(document.activeElement).not.toBe(el);
    expect(onBlur).toHaveBeenCalledTimes(1);
    expectOutcome(IME_REANCHOR_OUTCOME.POINTER);
  });

  it("正常还原时 onBlur 一次也不触发", () => {
    install();
    const el = makeTextarea();
    const onBlur = watchBlur(el);
    enterGap(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
    expect(onBlur).not.toHaveBeenCalled();
    expectOutcome(IME_REANCHOR_OUTCOME.REFOCUSED);
  });
});

describe("间隔内提前收尾", () => {
  it("护栏卸载：立即还回焦点并清掉重锚标记", () => {
    install();
    const el = makeTextarea();
    const onBlur = watchBlur(el);
    enterGap(el);
    uninstall?.();
    uninstall = null;
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
    expect(onBlur).not.toHaveBeenCalled();
    expectOutcome(IME_REANCHOR_OUTCOME.DISPOSED);
  });

  it("页面又失焦：立即还回焦点，不带着失焦状态切到后台", () => {
    install();
    const el = makeTextarea();
    enterGap(el);
    pageBlur();
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
    expectOutcome(IME_REANCHOR_OUTCOME.WINDOW_BLUR);
  });

  it("帧迟迟不来：兜底定时器把焦点还回去，并撤掉排着的帧", () => {
    const frames = createManualFrames();
    install({ frame: frames.schedule });
    const el = makeTextarea();
    pageFocus();
    frames.flush();
    expect(document.activeElement).not.toBe(el);
    elapse(IME_REANCHOR_GAP_FALLBACK_MS);
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
    expect(frames.pending()).toBe(0);
    expectOutcome(IME_REANCHOR_OUTCOME.FALLBACK);
  });
});
