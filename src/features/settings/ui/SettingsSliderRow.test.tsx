import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  SETTINGS_SLIDER_CONTROL_WIDTH_PX,
  SETTINGS_SLIDER_VALUE_WIDTH_PX,
  SettingsSliderRow,
} from "./SettingsSliderRow";

const STEPS = Array.from({ length: 10 }, (_, index) => ({ value: `s${index + 1}` }));
const DEFAULT = "s4";

function label(value: string): string {
  const n = Number(value.slice(1));
  return value === DEFAULT ? `第 ${n} 档 · 默认` : `第 ${n} 档`;
}

function Harness({
  initial = DEFAULT,
  onChange,
  commitOnRelease,
}: {
  initial?: string;
  onChange?: (v: string) => void;
  commitOnRelease?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <SettingsSliderRow
      title="字体大小"
      steps={STEPS}
      value={value}
      defaultValue={DEFAULT}
      defaultMark="默认"
      formatValue={label}
      ends={{ startLabel: "小字号", endLabel: "大字号" }}
      commitOnRelease={commitOnRelease}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("SettingsSliderRow", () => {
  it("标题在左；10 个刻度，只在默认档下方标「默认」；两端小号、大号 A", () => {
    const { container } = render(<Harness />);
    expect(screen.getByText("字体大小")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-slider-node]")).toHaveLength(10);
    const marks = container.querySelectorAll("[data-slider-mark]");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveAttribute("data-slider-mark", "3");
    expect(marks[0].textContent).toBe("默认");
    expect(screen.getByRole("img", { name: "小字号" }).textContent).toBe("A");
    expect(screen.getByRole("img", { name: "大字号" }).textContent).toBe("A");
  });

  it("aria：slider 带 min / max / now / valuetext，行右侧写当前档，不写 px", () => {
    render(<Harness />);
    const slider = screen.getByRole("slider", { name: "字体大小" });
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "9");
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    expect(slider).toHaveAttribute("aria-valuetext", "第 4 档 · 默认");
    expect(slider).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 4 档 · 默认");
    expect(document.body.textContent).not.toMatch(/px/);
  });

  it("已选的一段用主色，其余弱色", () => {
    const { container } = render(<Harness initial="s6" />);
    const nodes = [...container.querySelectorAll("[data-slider-node]")];
    expect(nodes.filter((node) => node.className.includes("bg-brand"))).toHaveLength(6);
    expect(nodes[6].className).toContain("bg-line-strong");
  });

  it("点刻度：onChange 收到那一档，行右侧跟着变", () => {
    const onChange = vi.fn();
    const { container } = render(<Harness onChange={onChange} />);
    fireEvent.click(container.querySelectorAll("[data-slider-node]")[8]);
    expect(onChange).toHaveBeenLastCalledWith("s9");
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuetext", "第 9 档");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 9 档");
  });

  it("键盘：←↓ 退一档、→↑ 进一档，PageDown / PageUp 三档，Home / End 到两端，越界不触发", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const slider = screen.getByRole("slider");
    const press = (key: string) => fireEvent.keyDown(slider, { key });
    press("ArrowRight");
    expect(onChange).toHaveBeenLastCalledWith("s5");
    press("ArrowUp");
    expect(onChange).toHaveBeenLastCalledWith("s6");
    press("ArrowLeft");
    expect(onChange).toHaveBeenLastCalledWith("s5");
    press("ArrowDown");
    expect(onChange).toHaveBeenLastCalledWith("s4");
    press("PageUp");
    expect(onChange).toHaveBeenLastCalledWith("s7");
    press("PageUp");
    expect(onChange).toHaveBeenLastCalledWith("s10");
    press("PageDown");
    expect(onChange).toHaveBeenLastCalledWith("s7");
    press("Home");
    expect(onChange).toHaveBeenLastCalledWith("s1");
    press("End");
    expect(onChange).toHaveBeenLastCalledWith("s10");
    onChange.mockClear();
    press("ArrowRight");
    press("PageUp");
    press("End");
    expect(onChange).not.toHaveBeenCalled();
    press("Home");
    press("PageDown");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("s1");
  });

  it("拖动：按指针位置吸附到最近一档，每跨一档调一次", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const slider = screen.getByRole("slider");
    const track = slider.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 900 }) as DOMRect;
    let captured = false;
    slider.setPointerCapture = () => {
      captured = true;
    };
    slider.hasPointerCapture = () => captured;
    // 900px 轨道 9 段，每段 100px。按在第 4 档附近：就是当前档，不触发。
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 310 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 420 });
    expect(onChange).toHaveBeenLastCalledWith("s5");
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 440 });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 5000 });
    expect(onChange).toHaveBeenLastCalledWith("s10");
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("commitOnRelease：拖动中行右侧文字跟预览走、不调 onChange，松手只提交一次", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} commitOnRelease />);
    const slider = screen.getByRole("slider");
    const track = slider.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 900 }) as DOMRect;
    let captured = false;
    slider.setPointerCapture = () => {
      captured = true;
    };
    slider.hasPointerCapture = () => captured;
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 310 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 520 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 610 });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 7 档");
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("s7");
    expect(screen.getByTestId("settings-slider-value").textContent).toBe("第 7 档");
  });

  it("滑条与刻度尺寸用 px 写死，不随根字号伸缩", () => {
    const { container } = render(<Harness />);
    const slider = screen.getByRole("slider");
    expect((slider.parentElement as HTMLElement).style.width).toBe("260px");
    const node = container.querySelector("[data-slider-node]") as HTMLElement;
    expect(node.style.width).toBe("8px");
    const thumb = container.querySelector("[data-slider-thumb]") as HTMLElement;
    expect(thumb.style.width).toBe("14px");
    // 两端「A」的字形大小也是 px，不用随根字号变的 text-* token。
    expect(screen.getByRole("img", { name: "小字号" }).style.fontSize).toBe("12px");
    expect(screen.getByRole("img", { name: "大字号" }).style.fontSize).toBe("18px");
  });

  it("窄窗口下标题不换行，只有控件区收缩", () => {
    render(<Harness />);
    const title = screen.getByTestId("settings-slider-title");
    expect(title.className).toContain("whitespace-nowrap");
    expect((title.parentElement as HTMLElement).className).not.toContain("min-w-0");
    const control = screen.getByTestId("settings-slider-control");
    expect(control.className).not.toContain("shrink-0");
    expect(control.className).toContain("min-w-0");
    expect(control.style.maxWidth).toBe(`${SETTINGS_SLIDER_CONTROL_WIDTH_PX}px`);
    expect(control.style.flexBasis).toBe(`${SETTINGS_SLIDER_CONTROL_WIDTH_PX}px`);
    expect(control.style.width).toBe("");
    const value = screen.getByTestId("settings-slider-value");
    expect(value.className).toContain("shrink-0");
    expect(value.className).toContain("whitespace-nowrap");
  });

  it("控件区（当前档文字 + 滑条）宽度上限固定 px：拖动途中和松手后都不变", () => {
    render(<Harness commitOnRelease />);
    const control = screen.getByTestId("settings-slider-control");
    const expected = `${SETTINGS_SLIDER_CONTROL_WIDTH_PX}px`;
    expect(control.style.maxWidth).toBe(expected);
    expect(control.style.flexBasis).toBe(expected);
    expect(screen.getByTestId("settings-slider-value").style.width).toBe(
      `${SETTINGS_SLIDER_VALUE_WIDTH_PX}px`,
    );
    const slider = screen.getByRole("slider");
    const track = slider.firstElementChild as HTMLElement;
    track.getBoundingClientRect = () => ({ left: 0, width: 900 }) as DOMRect;
    let captured = false;
    slider.setPointerCapture = () => {
      captured = true;
    };
    slider.hasPointerCapture = () => captured;
    fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 0 });
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 900 });
    expect(control.style.maxWidth).toBe(expected);
    expect(control.style.flexBasis).toBe(expected);
    fireEvent.pointerUp(slider, { pointerId: 1 });
    expect(control.style.maxWidth).toBe(expected);
    expect(control.style.flexBasis).toBe(expected);
  });
});
