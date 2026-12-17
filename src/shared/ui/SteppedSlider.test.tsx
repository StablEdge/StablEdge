import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SLIDER_BUBBLE_FADE_MS, SLIDER_BUBBLE_KEYBOARD_MS, SteppedSlider } from "./SteppedSlider";

const STEPS = ["xs", "sm", "md", "lg"] as const;
type Step = (typeof STEPS)[number];
const TRACK_LEFT_PX = 100;
const TRACK_WIDTH_PX = 300;

function Harness({
  initial = "sm",
  onChange,
  commitOnRelease,
  onPreviewChange,
}: {
  initial?: Step;
  onChange?: (v: Step) => void;
  commitOnRelease?: boolean;
  onPreviewChange?: (v: Step | null) => void;
}) {
  const [value, setValue] = useState<Step>(initial);
  return (
    <SteppedSlider
      values={STEPS}
      value={value}
      label="字号"
      valueText={(v) => `档位 ${v}`}
      commitOnRelease={commitOnRelease}
      onPreviewChange={onPreviewChange}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

/** 给滑条装上指针捕获和可变的轨道 rect；`rect.left` 可在拖动中途改，模拟页面重排。 */
function rigSlider(left = TRACK_LEFT_PX) {
  const slider = screen.getByRole("slider");
  const track = slider.firstElementChild as HTMLElement;
  const rect = { left, width: TRACK_WIDTH_PX };
  const readRect = vi.fn(() => ({ ...rect, right: rect.left + rect.width }) as DOMRect);
  track.getBoundingClientRect = readRect;
  let captured = false;
  slider.setPointerCapture = () => {
    captured = true;
  };
  slider.hasPointerCapture = () => captured;
  slider.releasePointerCapture = () => {
    captured = false;
  };
  return { slider, rect, readRect };
}

/** 第 index 档在轨道上的 clientX（LTR）。 */
function stepX(index: number, left = TRACK_LEFT_PX) {
  return left + (TRACK_WIDTH_PX / (STEPS.length - 1)) * index;
}

describe("SteppedSlider", () => {
  it("role=slider，带当前档的 aria 值和文字", () => {
    render(<Harness />);
    const slider = screen.getByRole("slider", { name: "字号" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", String(STEPS.length - 1));
    expect(slider).toHaveAttribute("aria-valuenow", "1");
    expect(slider).toHaveAttribute("aria-valuetext", "档位 sm");
  });

  it("每档一个节点，点节点直接选中那一档", () => {
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    const nodes = container.querySelectorAll("[data-slider-node]");
    expect(nodes).toHaveLength(STEPS.length);
    fireEvent.click(nodes[3]);
    expect(onChange).toHaveBeenLastCalledWith("lg");
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "档位 lg");
  });

  it("键盘：左右进退一档，Home / End 到两端，越界不触发", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const slider = screen.getByRole("slider");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("md");
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("sm");
    fireEvent.keyDown(slider, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("lg");
    onChange.mockClear();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(slider, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith("xs");
  });

  it("拖动：按指针位置吸附到最近一档", () => {
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    const slider = screen.getByRole("slider");
    const track = slider.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: TRACK_LEFT_PX, width: TRACK_WIDTH_PX }) as DOMRect;
    let captured = false;
    slider.setPointerCapture = () => {
      captured = true;
    };
    slider.hasPointerCapture = () => captured;

    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: TRACK_LEFT_PX });
    expect(onChange).toHaveBeenLastCalledWith("xs");
    // 走到 2/3 处附近 → 第三档。
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: TRACK_LEFT_PX + 190 });
    expect(onChange).toHaveBeenLastCalledWith("md");
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: TRACK_LEFT_PX + TRACK_WIDTH_PX + 50 });
    expect(onChange).toHaveBeenLastCalledWith("lg");
    expect(container.querySelectorAll("[data-slider-node]")).toHaveLength(STEPS.length);
  });

  it("复现反馈：轨道随值挪位时，几何锁定后光标不动档位就不动", () => {
    const onChange = vi.fn();
    render(<Harness initial="xs" onChange={onChange} />);
    const { slider, rect, readRect } = rigSlider();
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(1) });
    expect(onChange).toHaveBeenLastCalledWith("sm");
    // 改字号后整页重排，轨道右移一个多档的距离；光标原地抖动 1px。
    rect.left += 150;
    for (let i = 0; i < 6; i++) {
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(1) + (i % 2) });
    }
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(readRect).toHaveBeenCalledTimes(1);
  });

  describe("RTL：整条滑条跟随 dir 镜像", () => {
    function RtlHarness(props: Parameters<typeof Harness>[0]) {
      return (
        <div dir="rtl">
          <SteppedSlider
            values={STEPS}
            value={props.initial ?? "sm"}
            label="字号"
            valueText={(v) => `档位 ${v}`}
            nodeLabel={(v) => (v === "sm" ? "默认" : undefined)}
            ends={{ startLabel: "小", endLabel: "大" }}
            onChange={props.onChange ?? (() => {})}
          />
        </div>
      );
    }

    it("刻度、手柄、小字、填充都用 inset-inline-start / start，不写物理 left", () => {
      const { container } = render(<RtlHarness initial="lg" />);
      const nodes = [...container.querySelectorAll<HTMLElement>("[data-slider-node]")];
      expect(nodes.map((n) => n.style.insetInlineStart)).toEqual(
        [0, 1, 2, 3].map((i) => `${(i / 3) * 100}%`),
      );
      const thumb = container.querySelector<HTMLElement>("[data-slider-thumb]");
      // 最大档：inline-start 100%，RTL 下就是最左，也就是大「A」那一侧。
      expect(thumb?.style.insetInlineStart).toBe("100%");
      const mark = container.querySelector<HTMLElement>('[data-slider-mark="1"]');
      expect(mark?.style.insetInlineStart).toBe(`${(1 / 3) * 100}%`);
      for (const el of [...nodes, thumb, mark]) {
        expect(el?.style.left).toBe("");
        expect(el?.className).toContain("rtl:translate-x-1/2");
      }
      const fill = screen.getByRole("slider").querySelector(".bg-brand.start-0");
      expect(fill).not.toBeNull();
      expect(screen.getByRole("slider").style.paddingInlineStart).toBe("8px");
    });

    it("两端 A：小 A 在 inline-start、大 A 在 inline-end，与第 0 档 / 最大档同侧", () => {
      render(<RtlHarness />);
      const slider = screen.getByRole("slider");
      const row = [...(slider.parentElement as HTMLElement).children];
      // flex 行的 DOM 顺序 = inline 方向顺序：start A → slider → end A。
      expect(row[0]).toBe(screen.getByRole("img", { name: "小" }));
      expect(row[2]).toBe(screen.getByRole("img", { name: "大" }));
      expect(getComputedStyle(slider).direction).toBe("rtl");
    });

    it("键盘：ArrowRight / ArrowLeft 对调；Up/Down、PgUp/PgDn、Home/End 按值大小", () => {
      const onChange = vi.fn();
      render(<RtlHarness initial="sm" onChange={onChange} />);
      const slider = screen.getByRole("slider");
      const press = (key: string) => fireEvent.keyDown(slider, { key });
      press("ArrowLeft");
      expect(onChange).toHaveBeenLastCalledWith("md");
      press("ArrowRight");
      expect(onChange).toHaveBeenLastCalledWith("xs");
      press("ArrowUp");
      expect(onChange).toHaveBeenLastCalledWith("md");
      press("ArrowDown");
      expect(onChange).toHaveBeenLastCalledWith("xs");
      press("PageUp");
      expect(onChange).toHaveBeenLastCalledWith("lg");
      press("End");
      expect(onChange).toHaveBeenLastCalledWith("lg");
      press("Home");
      expect(onChange).toHaveBeenLastCalledWith("xs");
    });

    it("点击轨道 / 拖动：从右缘量，靠左是大档", () => {
      const onChange = vi.fn();
      render(<RtlHarness initial="sm" onChange={onChange} />);
      const { slider } = rigSlider();
      const right = TRACK_LEFT_PX + TRACK_WIDTH_PX;
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: TRACK_LEFT_PX + 5 });
      expect(onChange).toHaveBeenLastCalledWith("lg");
      fireEvent.pointerUp(slider, { pointerId: 1 });
      fireEvent.pointerDown(slider, { button: 0, pointerId: 2, clientX: right - 5 });
      expect(onChange).toHaveBeenLastCalledWith("xs");
      fireEvent.pointerMove(slider, { pointerId: 2, clientX: right - TRACK_WIDTH_PX * (2 / 3) });
      expect(onChange).toHaveBeenLastCalledWith("md");
    });

    it("commitOnRelease + RTL：往左拖是加大，松手提交", () => {
      const onChange = vi.fn();
      render(
        <div dir="rtl">
          <Harness initial="xs" onChange={onChange} commitOnRelease />
        </div>,
      );
      const { slider } = rigSlider();
      const right = TRACK_LEFT_PX + TRACK_WIDTH_PX;
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: right });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: right - TRACK_WIDTH_PX / 3 });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: right - (TRACK_WIDTH_PX * 2) / 3 });
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerUp(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith("md");
    });
  });

  describe("预览气泡", () => {
    function BubbleHarness({
      initial = "xs",
      onChange,
      dir,
    }: {
      initial?: Step;
      onChange?: (v: Step) => void;
      dir?: "rtl";
    }) {
      const [value, setValue] = useState<Step>(initial);
      return (
        <div dir={dir} data-slider-bubble-boundary="" data-testid="boundary">
          <SteppedSlider
            values={STEPS}
            value={value}
            label="字号"
            valueText={(v) => `档位 ${v}`}
            commitOnRelease
            bubble={(v) => <span data-testid="bubble-text">示例 {v}</span>}
            onChange={(next) => {
              setValue(next);
              onChange?.(next);
            }}
          />
        </div>
      );
    }
    const bubble = () => document.querySelector<HTMLElement>("[data-slider-bubble]");

    it("按住出现、跟着手柄走、松手消失；onChange 只调一次，气泡 aria-hidden 且不接指针", () => {
      vi.useFakeTimers();
      const onChange = vi.fn();
      render(<BubbleHarness onChange={onChange} />);
      const { slider } = rigSlider();
      expect(bubble()).toBeNull();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(0) });
      expect(bubble()).toHaveAttribute("data-slider-bubble", "shown");
      expect(bubble()).toHaveAttribute("aria-hidden", "true");
      expect(bubble()?.className).toContain("pointer-events-none");
      expect(screen.getByTestId("bubble-text").textContent).toBe("示例 xs");
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(3) });
      expect(screen.getByTestId("bubble-text").textContent).toBe("示例 lg");
      expect(bubble()?.style.insetInlineStart).toBe("100%");
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.pointerUp(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(bubble()).toHaveAttribute("data-slider-bubble", "fading");
      act(() => vi.advanceTimersByTime(SLIDER_BUBBLE_FADE_MS));
      expect(bubble()).toBeNull();
      expect(document.activeElement).toBe(slider);
      vi.useRealTimers();
    });

    it("键盘调档：气泡短暂出现，约 1 秒后淡出；连按会续时", () => {
      vi.useFakeTimers();
      render(<BubbleHarness initial="sm" />);
      const slider = screen.getByRole("slider");
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      expect(bubble()).toHaveAttribute("data-slider-bubble", "shown");
      expect(screen.getByTestId("bubble-text").textContent).toBe("示例 md");
      act(() => vi.advanceTimersByTime(SLIDER_BUBBLE_KEYBOARD_MS - 100));
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      act(() => vi.advanceTimersByTime(SLIDER_BUBBLE_KEYBOARD_MS - 100));
      expect(bubble()).toHaveAttribute("data-slider-bubble", "shown");
      act(() => vi.advanceTimersByTime(100));
      expect(bubble()).toHaveAttribute("data-slider-bubble", "fading");
      act(() => vi.advanceTimersByTime(SLIDER_BUBBLE_FADE_MS));
      expect(bubble()).toBeNull();
      vi.useRealTimers();
    });

    it("不传 bubble 时不出现气泡", () => {
      render(<Harness commitOnRelease />);
      const { slider } = rigSlider();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(2) });
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      expect(bubble()).toBeNull();
    });

    it("RTL：最大档气泡在左缘（inline-start 100%），超出边界时向内收进来", () => {
      render(<BubbleHarness dir="rtl" />);
      const boundary = screen.getByTestId("boundary");
      boundary.getBoundingClientRect = () =>
        ({ left: 90, right: 410, top: 0, bottom: 200, width: 320 }) as DOMRect;
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        // 气泡本体：最大档在 RTL 最左，居中后左缘伸出边界 30px。
        if (this.hasAttribute("data-slider-bubble-body")) {
          const shift = Number.parseFloat(this.style.transform.replace(/[^\d.-]/g, "") || "0");
          return { left: 64 + shift, right: 164 + shift, width: 100 } as DOMRect;
        }
        return { left: 0, right: 0, width: 0, top: 0 } as DOMRect;
      };
      const { slider } = rigSlider();
      try {
        fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: TRACK_LEFT_PX });
        expect(bubble()?.style.insetInlineStart).toBe("100%");
        expect(bubble()?.className).toContain("rtl:translate-x-1/2");
        const body = document.querySelector<HTMLElement>("[data-slider-bubble-body]");
        // 64 → 90 + 4（贴边留白）：向右收 30px。
        expect(body?.style.transform).toBe("translateX(30px)");
      } finally {
        delete (HTMLElement.prototype as Partial<HTMLElement>).getBoundingClientRect;
      }
    });
  });

  describe("commitOnRelease：拖动中只预览，松手才提交", () => {
    it("拖动中 onChange 一次都不调，手柄和读屏值跟预览走；松手只调一次", () => {
      const onChange = vi.fn();
      const onPreviewChange = vi.fn();
      const { container } = render(
        <Harness
          initial="xs"
          onChange={onChange}
          commitOnRelease
          onPreviewChange={onPreviewChange}
        />,
      );
      const { slider } = rigSlider();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(1) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(2) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(3) });
      expect(onChange).not.toHaveBeenCalled();
      expect(slider).toHaveAttribute("aria-valuetext", "档位 lg");
      expect(container.querySelectorAll("[data-active]")).toHaveLength(4);
      expect(onPreviewChange.mock.calls.map(([v]) => v)).toEqual(["sm", "md", "lg"]);
      fireEvent.pointerUp(slider, { pointerId: 1, clientX: stepX(3) });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith("lg");
      expect(onPreviewChange).toHaveBeenLastCalledWith(null);
      expect(slider).toHaveAttribute("aria-valuetext", "档位 lg");
    });

    it("拖一圈又回到原档：松手不提交", () => {
      const onChange = vi.fn();
      render(<Harness initial="sm" onChange={onChange} commitOnRelease />);
      const { slider } = rigSlider();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(1) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(3) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(1) });
      fireEvent.pointerUp(slider, { pointerId: 1 });
      expect(onChange).not.toHaveBeenCalled();
    });

    it("拖动中轨道 rect 变了（模拟 rem 变化），仍按锁定的 rect 换算，档位不来回跳", () => {
      const onPreviewChange = vi.fn();
      render(<Harness initial="xs" commitOnRelease onPreviewChange={onPreviewChange} />);
      const { slider, rect, readRect } = rigSlider();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(0) });
      const path = [stepX(1), stepX(1) + 1, stepX(2), stepX(2) - 1, stepX(2) + 1];
      path.forEach((clientX, i) => {
        rect.left = TRACK_LEFT_PX + (i % 2 === 0 ? 120 : -120);
        rect.width = TRACK_WIDTH_PX * (i % 2 === 0 ? 1.4 : 0.7);
        fireEvent.pointerMove(slider, { pointerId: 1, clientX });
      });
      // 单调前进：sm → md，没有回退、没有跳到两端。
      expect(onPreviewChange.mock.calls.map(([v]) => v)).toEqual(["sm", "md"]);
      expect(readRect).toHaveBeenCalledTimes(1);
    });

    it("pointercancel 与 pointerup 同一语义：提交手柄当前停的档", () => {
      const onChange = vi.fn();
      render(<Harness initial="xs" onChange={onChange} commitOnRelease />);
      const { slider } = rigSlider();
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(0) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(2) });
      fireEvent.pointerCancel(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenLastCalledWith("md");
      // 拖动已结束：再来的 move / up 不再改值。
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(3) });
      fireEvent.pointerUp(slider, { pointerId: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it("键盘不受影响：每按一次立即提交", () => {
      const onChange = vi.fn();
      render(<Harness initial="sm" onChange={onChange} commitOnRelease />);
      const slider = screen.getByRole("slider");
      fireEvent.keyDown(slider, { key: "ArrowRight" });
      expect(onChange).toHaveBeenLastCalledWith("md");
      fireEvent.keyDown(slider, { key: "PageDown" });
      expect(onChange).toHaveBeenLastCalledWith("xs");
      fireEvent.keyDown(slider, { key: "End" });
      expect(onChange).toHaveBeenLastCalledWith("lg");
      expect(onChange).toHaveBeenCalledTimes(3);
    });

    it("松手提交后下一帧把滑条留在视口里原来的位置（补滚动容器的 scrollTop）", () => {
      const frames: FrameRequestCallback[] = [];
      const raf = vi
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((cb: FrameRequestCallback) => frames.push(cb));
      render(
        <div data-testid="scroller" style={{ overflowY: "auto" }}>
          <Harness initial="xs" commitOnRelease />
        </div>,
      );
      const scroller = screen.getByTestId("scroller");
      Object.defineProperty(scroller, "scrollHeight", { value: 2000 });
      Object.defineProperty(scroller, "clientHeight", { value: 600 });
      scroller.scrollTop = 100;
      const { slider } = rigSlider();
      let top = 300;
      slider.getBoundingClientRect = () => ({ top }) as DOMRect;
      fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: stepX(0) });
      fireEvent.pointerMove(slider, { pointerId: 1, clientX: stepX(3) });
      fireEvent.pointerUp(slider, { pointerId: 1 });
      // 新字号把上方的行撑高，滑条下移了 40px。
      top = 340;
      frames.forEach((cb) => cb(0));
      expect(scroller.scrollTop).toBe(140);
      raf.mockRestore();
    });
  });
});
