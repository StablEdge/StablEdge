/**
 * 不打断：组字中、指针按住中推迟重锚；compositionend 丢失时按事件兜底，标记不会卡死。
 */
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IME_PROCESS_KEY_CODE,
  IME_REANCHOR_GAP_FRAMES,
  IME_REANCHOR_TRIGGER_FRAMES,
} from "./constants";
import {
  elapseFrames,
  elapseGap,
  elapseTrigger,
  makeTextarea,
  pageBlur,
  pageFocus,
  timerFrames,
} from "./imeAnchorTestUtils";
import { installImeReanchorGuard } from "./imeReanchor";

const SESSION_FRAMES = IME_REANCHOR_TRIGGER_FRAMES + IME_REANCHOR_GAP_FRAMES;

let uninstall: (() => void) | null = null;

function install() {
  uninstall = installImeReanchorGuard({ win: window, frame: timerFrames });
}

/** 推迟中的那次重锚恢复后：先 blur，隔够帧再回来。 */
function expectReanchorRuns(el: HTMLElement) {
  elapseTrigger();
  expect(document.activeElement).not.toBe(el);
  elapseGap();
  expect(document.activeElement).toBe(el);
}

/** 页面获焦触发了重锚，但因为推迟，走完整段帧焦点也一直留在输入框上。 */
function focusPageAndExpectDeferred(el: HTMLElement) {
  pageFocus();
  elapseFrames(SESSION_FRAMES);
  expect(document.activeElement).toBe(el);
}

beforeEach(() => {
  vi.useFakeTimers();
  install();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("组字中推迟", () => {
  it("切回时正在组字：推迟到 compositionend 后再重锚", () => {
    const el = makeTextarea();
    fireEvent.compositionStart(el);
    focusPageAndExpectDeferred(el);
    fireEvent.compositionEnd(el);
    expectReanchorRuns(el);
  });

  it("输入法处理中的按键（keyCode 229）先占住，不夹在它与 compositionstart 之间 blur", () => {
    const el = makeTextarea();
    fireEvent.keyDown(el, { key: "Process", keyCode: IME_PROCESS_KEY_CODE });
    focusPageAndExpectDeferred(el);
    fireEvent.compositionStart(el);
    fireEvent.compositionEnd(el);
    expectReanchorRuns(el);
  });
});

describe("compositionend 丢失的兜底", () => {
  it("来了一个非输入法按键：判定组字已结束，补做重锚", () => {
    const el = makeTextarea();
    fireEvent.compositionStart(el);
    focusPageAndExpectDeferred(el);
    fireEvent.keyDown(el, { key: "Enter" });
    expectReanchorRuns(el);
  });

  it("isComposing 为真的 input 不算结束，为假的 input 才算", () => {
    const el = makeTextarea();
    fireEvent.compositionStart(el);
    focusPageAndExpectDeferred(el);
    fireEvent.input(el, { isComposing: true });
    elapseFrames(SESSION_FRAMES);
    expect(document.activeElement).toBe(el);
    fireEvent.input(el, { isComposing: false });
    expectReanchorRuns(el);
  });

  it("页面失焦清掉组字标记：下一次切回照常重锚", () => {
    const el = makeTextarea();
    fireEvent.compositionStart(el);
    focusPageAndExpectDeferred(el);
    pageBlur();
    elapseFrames(SESSION_FRAMES);
    expect(document.activeElement).toBe(el);
    pageFocus();
    expectReanchorRuns(el);
  });
});

describe("指针按住中推迟", () => {
  it("点击激活时按住鼠标（可能在拖选）：推迟到松开再重锚", () => {
    const el = makeTextarea();
    fireEvent.pointerDown(el);
    focusPageAndExpectDeferred(el);
    fireEvent.pointerUp(el);
    expectReanchorRuns(el);
  });

  it("pointercancel 也算松开", () => {
    const el = makeTextarea();
    fireEvent.pointerDown(el);
    focusPageAndExpectDeferred(el);
    fireEvent.pointerCancel(el);
    expectReanchorRuns(el);
  });
});
