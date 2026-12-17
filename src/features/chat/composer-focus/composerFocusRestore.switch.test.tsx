/**
 * 应用内切换：从设置等页面切回对话、切换对话、新建对话后，输入框重新显示就自动获焦；
 * 焦点在别的编辑区、弹层开着、组字中、非聚焦栏时不抢。
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  elapse,
  elapseFrames,
  pageBlur,
  pageFocus,
  timerFrames,
} from "../../ime-anchor/imeAnchorTestUtils";
import { THREAD_SLOT_ATTR } from "../keep-alive/useThreadHostSlot";
import {
  installComposerFocusRestore,
  type ComposerFocusRestoreOptions,
} from "./composerFocusRestore";
import {
  caretIn,
  cleanupComposers,
  createManualDisplay,
  makeComposer,
  makeContainer,
  makeMonacoInput,
  openModal,
  placeCaret,
  testIsDisplayed,
} from "./composerFocusTestUtils";
import { COMPOSER_FOCUS_REQUEST_TTL_MS, COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES } from "./constants";

const mocks = vi.hoisted(() => ({ chat: { focusedChatGroupId: null as string | null } }));
vi.mock("../../../stores/chatStore", () => ({ useChatStore: { getState: () => mocks.chat } }));

const CARET_OFFSET = 3;
const PAST_TTL_MS = COMPOSER_FOCUS_REQUEST_TTL_MS * 2;
const WAIT_FRAMES = 5;
const FOCUSED_GROUP = "group-left";
const OTHER_GROUP = "group-right";

let uninstall: (() => void) | null = null;
let display = createManualDisplay();

function install(opts: Partial<ComposerFocusRestoreOptions> = {}) {
  uninstall = installComposerFocusRestore({
    win: window,
    frame: timerFrames,
    now: () => Date.now(),
    hasFocus: () => true,
    displayWatcher: display.factory,
    isDisplayed: testIsDisplayed,
    isPrimary: () => true,
    ...opts,
  });
}

/** 切走：容器隐藏，Chromium 把焦点从被隐藏的输入框挪到 body。 */
function hide(container: HTMLElement, composer: HTMLElement) {
  container.hidden = true;
  composer.blur();
}

/** 切回：容器重新显示，ResizeObserver 报输入框有了面积。 */
function reveal(container: HTMLElement, composer: HTMLElement) {
  container.hidden = false;
  display.show(composer);
}

function settleSwitch() {
  elapseFrames(COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES);
}

beforeEach(() => {
  vi.useFakeTimers();
  display = createManualDisplay();
  mocks.chat.focusedChatGroupId = null;
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  cleanupComposers();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("切页面 / 切对话后获焦", () => {
  it("从设置页切回对话：输入框获焦，光标回到切走前的位置", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    el.focus();
    placeCaret(el, CARET_OFFSET);
    hide(workspace, el);
    reveal(workspace, el);
    settleSwitch();
    expect(document.activeElement).toBe(el);
    expect(caretIn(el)?.offset).toBe(CARET_OFFSET);
  });

  it("从没放过光标的输入框：光标放到末尾", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    window.getSelection()?.removeAllRanges();
    hide(workspace, el);
    reveal(workspace, el);
    settleSwitch();
    expect(document.activeElement).toBe(el);
    expect(caretIn(el)).toEqual({ node: el, offset: el.childNodes.length });
  });

  it("切页时焦点落在导航按钮上：照样聚焦输入框", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    hide(workspace, el);
    const nav = document.createElement("button");
    document.body.appendChild(nav);
    nav.focus();
    reveal(workspace, el);
    settleSwitch();
    expect(document.activeElement).toBe(el);
  });

  it("切换对话 A → B：B 的输入框获焦", () => {
    const viewA = makeContainer();
    const viewB = makeContainer();
    viewB.hidden = true;
    const a = makeComposer({ threadId: "a", parent: viewA });
    const b = makeComposer({ threadId: "b", parent: viewB });
    install();
    expect(display.isWatched(a) && display.isWatched(b)).toBe(true);
    a.focus();
    hide(viewA, a);
    reveal(viewB, b);
    settleSwitch();
    expect(document.activeElement).toBe(b);
  });

  it("新建对话：之后才登记的草稿输入框也被监听并获焦，注销后不再监听", () => {
    install();
    const draftView = makeContainer();
    const el = makeComposer({ parent: draftView });
    expect(display.isWatched(el)).toBe(true);
    display.show(el);
    settleSwitch();
    expect(document.activeElement).toBe(el);
    cleanupComposers();
    expect(display.isWatched(el)).toBe(false);
  });

  it("分屏：只给聚焦栏的输入框聚焦", () => {
    mocks.chat.focusedChatGroupId = FOCUSED_GROUP;
    const left = makeComposer({
      threadId: "l",
      parent: makeContainer({ [THREAD_SLOT_ATTR]: FOCUSED_GROUP }),
    });
    const right = makeComposer({
      threadId: "r",
      parent: makeContainer({ [THREAD_SLOT_ATTR]: OTHER_GROUP }),
    });
    install({ isPrimary: undefined });
    display.show(right);
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
    display.show(left);
    settleSwitch();
    expect(document.activeElement).toBe(left);
  });
});

describe("不抢焦点", () => {
  it.each([
    ["Monaco", () => makeMonacoInput()],
    [
      "别的输入框",
      () => {
        const input = document.createElement("input");
        input.type = "text";
        document.body.appendChild(input);
        return input;
      },
    ],
  ])("焦点在%s里：不抢", (_label, make) => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    hide(workspace, el);
    const other = make();
    other.focus();
    reveal(workspace, el);
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(other);
  });

  it("弹窗开着：等它关掉再聚焦", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    hide(workspace, el);
    const modal = openModal();
    reveal(workspace, el);
    elapseFrames(COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES + WAIT_FRAMES);
    expect(document.activeElement).toBe(document.body);
    modal.remove();
    elapseFrames(1);
    expect(document.activeElement).toBe(el);
  });

  it("用户在聚焦前点了别处：取消", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    hide(workspace, el);
    reveal(workspace, el);
    act(() => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
  });

  it("别的输入框正在组字：不打断，组字结束后也不抢", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    hide(workspace, el);
    const search = document.createElement("input");
    search.type = "text";
    document.body.appendChild(search);
    search.focus();
    act(() => {
      search.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    const focusSpy = vi.spyOn(el, "focus");
    reveal(workspace, el);
    elapseFrames(COMPOSER_FOCUS_SWITCH_SETTLE_FRAMES + WAIT_FRAMES);
    act(() => {
      search.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    elapse(PAST_TTL_MS);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(search);
  });

  it("卸载后重新显示、切回窗口都不再聚焦，显示监听一并释放", () => {
    const workspace = makeContainer();
    const el = makeComposer({ threadId: "t1", parent: workspace });
    install();
    el.focus();
    pageBlur();
    uninstall?.();
    uninstall = null;
    expect(display.disposed()).toBe(true);
    hide(workspace, el);
    reveal(workspace, el);
    pageFocus();
    elapse(PAST_TTL_MS);
    expect(document.activeElement).toBe(document.body);
  });
});
