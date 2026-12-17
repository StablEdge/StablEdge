/**
 * 切应用再切回：失焦前焦点在输入框里才还回去（含光标），别的情况一律不抢。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createNativeFocus,
  elapse,
  elapseFrames,
  pageBlur,
  pageFocus,
  timerFrames,
} from "../../ime-anchor/imeAnchorTestUtils";
import { setImeReanchoring } from "../../ime-anchor/reanchorFlag";
import {
  installComposerFocusRestore,
  type ComposerFocusRestoreOptions,
} from "./composerFocusRestore";
import {
  caretIn,
  cleanupComposers,
  createManualDisplay,
  makeComposer,
  makeMonacoInput,
  moveCaretOutside,
  openModal,
  placeCaret,
  testIsDisplayed,
} from "./composerFocusTestUtils";
import { COMPOSER_FOCUS_REQUEST_TTL_MS, COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES } from "./constants";

const mocks = vi.hoisted(() => ({ chat: { focusedChatGroupId: null as string | null } }));
vi.mock("../../../stores/chatStore", () => ({ useChatStore: { getState: () => mocks.chat } }));

/** 光标放在「你好|世界」中间。 */
const CARET_OFFSET = 2;
/** 远超 TTL 的等待：证明超时后不会再把焦点拉回来。 */
const PAST_TTL_MS = COMPOSER_FOCUS_REQUEST_TTL_MS * 2;
/** 明显不到 TTL 的帧数：弹窗开着时一直在等。 */
const WAIT_FRAMES = 5;

let uninstall: (() => void) | null = null;
let pageHasFocus = true;

function install(opts: Partial<ComposerFocusRestoreOptions> = {}) {
  uninstall = installComposerFocusRestore({
    win: window,
    frame: timerFrames,
    now: () => Date.now(),
    hasFocus: () => pageHasFocus,
    displayWatcher: createManualDisplay().factory,
    isDisplayed: testIsDisplayed,
    isPrimary: () => true,
    ...opts,
  });
}

/** 输入框聚焦、光标在中间，然后切走：窗口失焦，焦点随后掉到 body（MoveFocus 还原不到输入框）。 */
function focusThenSwitchAway(el: HTMLElement) {
  el.focus();
  placeCaret(el, CARET_OFFSET);
  pageBlur();
  el.blur();
  moveCaretOutside();
}

function settleRestore() {
  elapseFrames(COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES);
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  pageHasFocus = true;
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  cleanupComposers();
  setImeReanchoring(false);
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("切回窗口还焦点", () => {
  it("失焦前焦点在输入框里：切回后焦点和光标都还回来", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    pageFocus();
    settleRestore();
    expect(document.activeElement).toBe(el);
    expect(caretIn(el)?.offset).toBe(CARET_OFFSET);
  });

  it("新对话草稿的输入框同样还回来", () => {
    const el = makeComposer();
    install();
    focusThenSwitchAway(el);
    pageFocus();
    settleRestore();
    expect(document.activeElement).toBe(el);
  });

  it("失焦前焦点不在输入框里：切回后不抢", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    pageBlur();
    button.blur();
    pageFocus();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
    expect(caretIn(el)).toBeNull();
  });

  it("切回时焦点已经在别的输入框 / Monaco 里：不抢", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    const monaco = makeMonacoInput();
    pageFocus();
    monaco.focus();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(monaco);
  });

  it("宿主已把焦点还给输入框：不重复聚焦、不动光标", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    el.focus();
    placeCaret(el, CARET_OFFSET);
    pageBlur();
    const focusSpy = vi.spyOn(el, "focus");
    pageFocus();
    elapse(PAST_TTL_MS);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(caretIn(el)?.offset).toBe(CARET_OFFSET);
  });
});

describe("弹层开着不抢", () => {
  it("模态弹窗开着一直等，在超时前关掉就还回去", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    const modal = openModal();
    pageFocus();
    settleRestore();
    elapseFrames(WAIT_FRAMES);
    expect(document.activeElement).toBe(document.body);
    modal.remove();
    elapseFrames(1);
    expect(document.activeElement).toBe(el);
  });

  it("弹窗开到超时之后：放弃，关掉也不再拉回来", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    const modal = openModal();
    pageFocus();
    elapse(PAST_TTL_MS);
    modal.remove();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
  });

  it("菜单开着：不抢", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    pageFocus();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("宿主焦点与可见性兜底", () => {
  it("宿主报失焦 / 获焦（DOM 事件没来）也能还回去", async () => {
    const native = createNativeFocus();
    const el = makeComposer({ threadId: "t1" });
    install({ focusSource: native.source });
    await act(async () => {});
    el.focus();
    native.emit(false);
    el.blur();
    native.emit(true);
    settleRestore();
    expect(document.activeElement).toBe(el);
  });

  it("宿主报获焦但页面还没焦点：先不动，等页面真正获焦再还", async () => {
    const native = createNativeFocus();
    const el = makeComposer({ threadId: "t1" });
    install({ focusSource: native.source });
    await act(async () => {});
    el.focus();
    native.emit(false);
    el.blur();
    pageHasFocus = false;
    native.emit(true);
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
    pageHasFocus = true;
    pageFocus();
    settleRestore();
    expect(document.activeElement).toBe(el);
  });

  it("页面变隐藏再变可见：还回去", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    el.focus();
    setVisibility("hidden");
    el.blur();
    setVisibility("visible");
    settleRestore();
    expect(document.activeElement).toBe(el);
  });

  it("还没来得及聚焦又切走：下次切回仍然还回去", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    pageFocus();
    pageBlur();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
    pageFocus();
    settleRestore();
    expect(document.activeElement).toBe(el);
  });

  it("用户切回后先点了别处：不再替他聚焦", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    pageFocus();
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("输入法", () => {
  it("重锚进行中：等它结束，不在 blur → focus 间隔里插手", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    pageFocus();
    setImeReanchoring(true);
    const focusSpy = vi.spyOn(el, "focus");
    elapseFrames(COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES + WAIT_FRAMES);
    expect(focusSpy).not.toHaveBeenCalled();
    setImeReanchoring(false);
    elapseFrames(1);
    expect(document.activeElement).toBe(el);
  });

  it("组字中：不打断，组字结束后再还", () => {
    const el = makeComposer({ threadId: "t1" });
    install();
    focusThenSwitchAway(el);
    pageFocus();
    act(() => {
      window.dispatchEvent(new CompositionEvent("compositionstart"));
    });
    const focusSpy = vi.spyOn(el, "focus");
    elapseFrames(COMPOSER_FOCUS_RESTORE_SETTLE_FRAMES + WAIT_FRAMES);
    expect(focusSpy).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new CompositionEvent("compositionend"));
    });
    elapseFrames(1);
    expect(document.activeElement).toBe(el);
  });
});
