/**
 * 全局开关（0092）：开启态蓝色实心轨道 + 白色滑块，关闭态空心描边轨道 + 弱色滑块；
 * 禁用态、聚焦环都在，过渡只动填充、描边与位移；滑块在 sm / md、开 / 关下四边边距相等。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SWITCH_TRACK_OFF_CLASS, SWITCH_TRACK_ON_CLASS, Switch, SwitchTrack } from "./Switch";

function parts(root: Element | null) {
  const svg = root as SVGSVGElement;
  return {
    svg,
    track: svg.querySelector("rect") as SVGRectElement,
    knob: svg.querySelector("circle") as SVGCircleElement,
  };
}

function track() {
  return parts(screen.getByRole("switch").firstElementChild);
}

describe("Switch", () => {
  it("开启态是 switch-on 实心轨道、白色滑块，不加描边", () => {
    render(<Switch checked onChange={vi.fn()} ariaLabel="on" />);
    const { track: rail, knob } = track();
    expect(SWITCH_TRACK_ON_CLASS).toBe("fill-switch-on stroke-switch-on");
    expect(rail).toHaveClass("fill-switch-on", "stroke-switch-on");
    expect(rail.getAttribute("class")).not.toMatch(/brand|line-strong/);
    expect(knob).toHaveClass("fill-on-accent");
    expect(knob.style.transform).toBe("translateX(20px)");
  });

  it("关闭态是空心轨道加 strong 描边，滑块用弱色并在左", () => {
    render(<Switch checked={false} onChange={vi.fn()} ariaLabel="off" />);
    const { track: rail, knob } = track();
    expect(SWITCH_TRACK_OFF_CLASS).toBe("fill-transparent stroke-line-strong");
    expect(rail).toHaveClass("fill-transparent", "stroke-line-strong");
    expect(knob).toHaveClass("fill-fg-subtle");
    expect(knob.style.transform).toBe("translateX(0px)");
  });

  it("滑块和轨道画在同一个 SVG 里，四边边距相等（不靠各自对齐像素的小数偏移）", () => {
    for (const [size, width, height] of [
      ["sm", 36, 20],
      ["md", 44, 24],
    ] as const) {
      for (const checked of [false, true]) {
        const { container, unmount } = render(<SwitchTrack checked={checked} size={size} />);
        const { svg, knob } = parts(container.firstElementChild);
        expect(svg.getAttribute("viewBox")).toBe(`0 0 ${width} ${height}`);
        expect(svg).toHaveClass("overflow-visible");
        const r = Number(knob.getAttribute("r"));
        const cy = Number(knob.getAttribute("cy"));
        const shift = Number(/translateX\((\d+)px\)/.exec(knob.style.transform)?.[1]);
        const cx = Number(knob.getAttribute("cx")) + shift;
        const vertical = cy - r;
        expect(height - (cy + r)).toBe(vertical);
        expect(checked ? width - (cx + r) : cx - r).toBe(vertical);
        unmount();
      }
    }
  });

  it("禁用态半透明且不可点，聚焦环保留", () => {
    const onChange = vi.fn();
    render(<Switch checked onChange={onChange} disabled ariaLabel="x" />);
    const button = screen.getByRole("switch");
    expect(button).toBeDisabled();
    expect(button).toHaveClass(
      "disabled:opacity-50",
      "focus-visible:outline-2",
      "focus-visible:outline-line-strong",
    );
    fireEvent.click(button);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("动画只过渡填充、描边与位移", () => {
    const { container } = render(<SwitchTrack checked size="sm" animated />);
    const { track: rail, knob } = parts(container.firstElementChild);
    expect(rail).toHaveClass("transition-[fill,stroke,transform]");
    expect(knob).toHaveClass("transition-[fill,stroke,transform]");
    expect(knob.style.transform).toBe("translateX(16px)");
  });
});
