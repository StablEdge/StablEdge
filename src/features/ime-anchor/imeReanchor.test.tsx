import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: () => undefined,
}));

import { SkillSuggestMenu } from "../../components/Chat/SkillSuggestMenu";
import { IME_REANCHOR_RESIZE_DEBOUNCE_MS } from "./constants";
import { elapse, elapseGap, elapseTrigger, makeTextarea, timerFrames } from "./imeAnchorTestUtils";
import { installImeReanchorGuard, type WindowFocusSource } from "./imeReanchor";
import { isImeReanchoring } from "./reanchorFlag";

let uninstall: (() => void) | null = null;
let focusListener: ((focused: boolean) => void) | null = null;
const focusSource: WindowFocusSource = (listener) => {
  focusListener = listener;
  return Promise.resolve(() => {
    focusListener = null;
  });
};

function install() {
  uninstall = installImeReanchorGuard({ win: window, focusSource, frame: timerFrames });
}

function resizeAndSettle() {
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  elapse(IME_REANCHOR_RESIZE_DEBOUNCE_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  focusListener = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("installImeReanchorGuard", () => {
  it("resize 防抖后先 blur，等够间隔再把焦点和光标还回来", () => {
    install();
    const el = makeTextarea();
    el.setSelectionRange(1, 3);
    resizeAndSettle();
    expect(document.activeElement).not.toBe(el);
    expect(isImeReanchoring()).toBe(true);
    elapseGap();
    expect(document.activeElement).toBe(el);
    expect([el.selectionStart, el.selectionEnd]).toEqual([1, 3]);
    expect(isImeReanchoring()).toBe(false);
  });

  // 页面已有焦点、却没收到 window `focus` 时，宿主 `Focused(true)` 兜底触发（见 imeReanchor.ts）。
  it("原生窗口重新获焦后重锚，失焦不触发", async () => {
    install();
    await act(async () => {});
    const el = makeTextarea();
    act(() => focusListener?.(false));
    elapseTrigger();
    expect(document.activeElement).toBe(el);
    act(() => focusListener?.(true));
    elapseTrigger();
    expect(document.activeElement).not.toBe(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
  });

  it("焦点不在可编辑元素上时什么也不做", () => {
    install();
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    resizeAndSettle();
    expect(document.activeElement).toBe(button);
    expect(isImeReanchoring()).toBe(false);
  });

  it("组字中不打断，组字结束后补一次", () => {
    install();
    const el = makeTextarea();
    fireEvent.compositionStart(el);
    resizeAndSettle();
    expect(document.activeElement).toBe(el);
    fireEvent.compositionEnd(el);
    elapseTrigger();
    expect(document.activeElement).not.toBe(el);
    elapseGap();
    expect(document.activeElement).toBe(el);
  });

  it("间隔内按键立即还焦点，不吞字", () => {
    install();
    const el = makeTextarea();
    resizeAndSettle();
    expect(document.activeElement).not.toBe(el);
    fireEvent.keyDown(window, { key: "a" });
    expect(document.activeElement).toBe(el);
    expect(isImeReanchoring()).toBe(false);
  });

  it("间隔内用户点了别处就不再抢回焦点", () => {
    install();
    const el = makeTextarea();
    resizeAndSettle();
    fireEvent.pointerDown(document.body);
    elapseGap();
    expect(document.activeElement).not.toBe(el);
    expect(isImeReanchoring()).toBe(false);
  });

  it("contenteditable 重锚后还原选区", () => {
    install();
    const el = document.createElement("div");
    el.setAttribute("contenteditable", "true");
    el.tabIndex = 0;
    el.textContent = "输入法测试";
    document.body.appendChild(el);
    el.focus();
    const range = document.createRange();
    range.setStart(el.firstChild as Text, 2);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    resizeAndSettle();
    elapseGap();
    expect(document.activeElement).toBe(el);
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(2);
  });

  it("卸载后不再响应", () => {
    install();
    uninstall?.();
    uninstall = null;
    const el = makeTextarea();
    resizeAndSettle();
    expect(document.activeElement).toBe(el);
  });
});

describe("重锚不触发各处失焦逻辑", () => {
  it("输入框自己的 onBlur / onFocus 看不到这次转移", () => {
    install();
    const onBlur = vi.fn();
    const onFocus = vi.fn();
    const { getByRole } = render(<textarea aria-label="draft" onBlur={onBlur} onFocus={onFocus} />);
    const el = getByRole("textbox");
    act(() => el.focus());
    onFocus.mockClear();
    resizeAndSettle();
    elapseGap();
    expect(document.activeElement).toBe(el);
    expect(onBlur).not.toHaveBeenCalled();
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("/ 技能菜单开着时重锚，菜单不被关闭", () => {
    install();
    const onClose = vi.fn();
    const { getByLabelText } = render(
      <div>
        <div contentEditable suppressContentEditableWarning aria-label="composer" tabIndex={0}>
          /sk
        </div>
        <SkillSuggestMenu
          open
          skills={[{ name: "skill-a", description: "", enabled: true }]}
          activeIdx={0}
          panelRef={{ current: null }}
          onActiveIdxChange={vi.fn()}
          onPick={vi.fn()}
          onClose={onClose}
        />
      </div>,
    );
    const composer = getByLabelText("composer");
    act(() => composer.focus());
    resizeAndSettle();
    elapseGap();
    expect(document.activeElement).toBe(composer);
    expect(onClose).not.toHaveBeenCalled();
  });
});
