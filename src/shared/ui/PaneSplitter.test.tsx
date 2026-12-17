import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readSplitterHitStart } from "./__fixtures__/splitterHitProbe";
import { PaneSplitter } from "./PaneSplitter";
import { SPLITTER_DATA_ATTR } from "./splitterMetrics";

const HIT_SELECTOR = `[${SPLITTER_DATA_ATTR.PLACEMENT}]`;

describe("PaneSplitter 命中区", () => {
  it("竖边界：热区从边界起往右，不伸进左栏（左栏贴边的滚动条整条可点）", () => {
    const { container } = render(<PaneSplitter orientation="vertical" onResizeStart={vi.fn()} />);
    const hit = container.querySelector(HIT_SELECTOR);
    const start = readSplitterHitStart(hit);
    expect(start.boundary).toBe("0px");
    expect(start.offsetRem).toBeGreaterThanOrEqual(0);
    expect(hit).toHaveClass("cursor-col-resize");
  });

  it("横边界：热区从边界起往下，不伸进上栏", () => {
    const { container } = render(<PaneSplitter orientation="horizontal" onResizeStart={vi.fn()} />);
    const hit = container.querySelector(HIT_SELECTOR);
    expect(readSplitterHitStart(hit).offsetRem).toBeGreaterThanOrEqual(0);
    expect(hit).toHaveClass("cursor-row-resize");
  });

  it("悬停短条和边线不吃指针事件；按下热区开始拖拽", () => {
    const onResizeStart = vi.fn();
    const { container } = render(
      <PaneSplitter orientation="vertical" onResizeStart={onResizeStart} />,
    );
    const hit = container.querySelector(HIT_SELECTOR) as HTMLElement;
    const decorations = hit.querySelectorAll("span");
    expect(decorations.length).toBeGreaterThan(0);
    decorations.forEach((el) => expect(el).toHaveClass("pointer-events-none"));
    fireEvent.pointerDown(hit, { button: 0, pointerId: 1 });
    expect(onResizeStart).toHaveBeenCalledOnce();
  });
});
