// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { BUBBLE_EDIT_MORPH_EASING, BUBBLE_EDIT_MORPH_MS } from "./constants";
import { useBubbleEditMorph, type BubbleEditMorph } from "./useBubbleEditMorph";
import { isPositionHeld } from "../render-window/elementPositionHold";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";

interface FakeAnimation {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  finish: () => void;
  cancel: ReturnType<typeof vi.fn>;
}

let animations: FakeAnimation[] = [];
const animateDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "animate");

function stubAnimate(): void {
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value: function (this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      let resolve: () => void = () => {};
      const finished = new Promise<void>((done) => {
        resolve = done;
      });
      const fake: FakeAnimation = {
        target: this,
        keyframes,
        options,
        finish: () => resolve(),
        cancel: vi.fn(() => resolve()),
      };
      animations.push(fake);
      return { finished, cancel: fake.cancel } as unknown as Animation;
    },
  });
}

let latest: BubbleEditMorph | null = null;

function Harness({ editing }: { editing: boolean }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLDivElement>(null);
  const morph = useBubbleEditMorph({ editing, frameRef, headerRef, barRef, columnRef, editRef });
  latest = morph;
  return (
    <div {...{ [CHAT_SCROLL_ROOT_ATTR]: "" }} data-testid="scroll">
      {morph.showEdit && <div ref={headerRef} data-testid="header" />}
      <div ref={frameRef} data-testid="frame">
        {morph.showEdit ? (
          <div ref={columnRef}>
            <div ref={editRef} contentEditable suppressContentEditableWarning data-testid="edit" />
            <div ref={barRef} data-testid="bar" />
          </div>
        ) : (
          <span data-testid="normal">原文</span>
        )}
      </div>
    </div>
  );
}

function frameAnimations(): FakeAnimation[] {
  const frame = document.querySelector("[data-testid='frame']");
  return animations.filter((animation) => animation.target === frame);
}

beforeEach(() => {
  animations = [];
  latest = null;
});

afterEach(() => {
  if (animateDescriptor) Object.defineProperty(Element.prototype, "animate", animateDescriptor);
  else delete (Element.prototype as { animate?: unknown }).animate;
  vi.restoreAllMocks();
});

describe("useBubbleEditMorph", () => {
  it("没有 Element.animate（jsdom）时直接切换", () => {
    const view = render(<Harness editing={false} />);
    act(() => latest?.capture());
    view.rerender(<Harness editing />);
    expect(view.getByTestId("edit")).toBeTruthy();
    view.rerender(<Harness editing={false} />);
    expect(latest?.showEdit).toBe(false);
    expect(view.getByTestId("normal")).toBeTruthy();
  });

  it("进入时外框按定稿时长与曲线补间，模式条与操作条一起动", () => {
    stubAnimate();
    const view = render(<Harness editing={false} />);
    act(() => latest?.capture());
    view.rerender(<Harness editing />);
    const [frame] = frameAnimations();
    expect(frame.options.duration).toBe(BUBBLE_EDIT_MORPH_MS);
    expect(frame.options.easing).toBe(BUBBLE_EDIT_MORPH_EASING);
    const targets = animations.map((animation) => (animation.target as HTMLElement).dataset.testid);
    expect(targets).toEqual(["frame", "header", "bar"]);
    expect(view.getByTestId("frame").style.overflow).toBe("hidden");
  });

  it("补间结束后去掉 overflow:hidden 与锁宽", async () => {
    stubAnimate();
    const view = render(<Harness editing={false} />);
    act(() => latest?.capture());
    view.rerender(<Harness editing />);
    await act(async () => {
      frameAnimations()[0].finish();
      await Promise.resolve();
    });
    expect(view.getByTestId("frame").style.overflow).toBe("");
  });

  it("退出时保留编辑态 DOM、立即不可编辑，补间结束才换回常态", async () => {
    stubAnimate();
    const view = render(<Harness editing={false} />);
    act(() => latest?.capture());
    view.rerender(<Harness editing />);
    view.rerender(<Harness editing={false} />);
    expect(latest?.leaving).toBe(true);
    expect(view.getByTestId("edit").getAttribute("contenteditable")).toBe("false");
    const exit = frameAnimations().at(-1);
    expect(exit?.options.fill).toBe("forwards");
    await act(async () => {
      exit?.finish();
      await Promise.resolve();
    });
    expect(latest?.showEdit).toBe(false);
    expect(view.getByTestId("normal")).toBeTruthy();
  });

  it("减少动态效果时即使有 Element.animate 也直接切换", () => {
    stubAnimate();
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const view = render(<Harness editing={false} />);
    act(() => latest?.capture());
    view.rerender(<Harness editing />);
    expect(animations).toHaveLength(0);
    view.rerender(<Harness editing={false} />);
    expect(latest?.showEdit).toBe(false);
  });

  it("吸顶的气泡不钉外框，补间期间不占用滚动", () => {
    stubAnimate();
    const view = render(
      <div data-chat-pinned-lead="">
        <Harness editing={false} />
      </div>,
    );
    act(() => latest?.capture());
    view.rerender(
      <div data-chat-pinned-lead="">
        <Harness editing />
      </div>,
    );
    expect(frameAnimations()).toHaveLength(1);
    expect(isPositionHeld(view.getByTestId("scroll"))).toBe(false);
  });
});
