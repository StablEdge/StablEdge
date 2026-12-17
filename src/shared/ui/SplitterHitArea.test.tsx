import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readSplitterHitStart } from "./__fixtures__/splitterHitProbe";
import { SplitterHitArea } from "./SplitterHitArea";
import {
  SPLITTER_DATA_ATTR,
  SPLITTER_PLACEMENT,
  splitterHitStartCss,
  splitterHitThicknessCss,
} from "./splitterMetrics";

const SECONDARY_BUTTON = 2;

describe("SplitterHitArea", () => {
  it("AFTER + physical：竖分界线按物理 left 定位，起点就是分界线", () => {
    render(
      <SplitterHitArea
        role="separator"
        orientation="vertical"
        placement={SPLITTER_PLACEMENT.AFTER}
        boundary="240px"
        physical
      />,
    );
    const hit = screen.getByRole("separator");
    expect(hit.style.left).toBe(splitterHitStartCss("240px"));
    expect(hit.style.width).toBe(splitterHitThicknessCss());
    expect(readSplitterHitStart(hit)).toEqual({ boundary: "240px", offsetRem: 0 });
  });

  // 默认走 inset-inline-start（RTL 下自动镜像）；jsdom 的 CSSStyleDeclaration 不一定认这个
  // 逻辑属性，这里只断言没有落到物理 left 上。
  it("AFTER 默认不用物理 left 定位", () => {
    render(<SplitterHitArea role="separator" orientation="vertical" placement="after" />);
    const hit = screen.getByRole("separator");
    expect(hit.style.left).toBe("");
    expect(readSplitterHitStart(hit).offsetRem).toBe(0);
  });

  it("GAP 不自己定位，也不输出贴分界线的起点标记", () => {
    render(
      <SplitterHitArea
        role="separator"
        orientation="horizontal"
        placement={SPLITTER_PLACEMENT.GAP}
        className="relative h-1.5"
      />,
    );
    const hit = screen.getByRole("separator");
    expect(hit.getAttribute(SPLITTER_DATA_ATTR.PLACEMENT)).toBe(SPLITTER_PLACEMENT.GAP);
    expect(hit.hasAttribute(SPLITTER_DATA_ATTR.HIT_START)).toBe(false);
    expect(hit).not.toHaveClass("absolute");
    expect(hit).toHaveClass("cursor-row-resize");
  });

  it("左键按下捕获指针并转给调用方；右键不捕获", () => {
    const onPointerDown = vi.fn();
    render(
      <SplitterHitArea
        role="separator"
        orientation="vertical"
        placement={SPLITTER_PLACEMENT.AFTER}
        onPointerDown={onPointerDown}
      />,
    );
    const hit = screen.getByRole("separator");
    const capture = vi.fn();
    hit.setPointerCapture = capture;
    fireEvent.pointerDown(hit, { button: SECONDARY_BUTTON, pointerId: 3 });
    expect(capture).not.toHaveBeenCalled();
    fireEvent.pointerDown(hit, { button: 0, pointerId: 4 });
    expect(capture).toHaveBeenCalledWith(4);
    expect(onPointerDown).toHaveBeenCalledTimes(2);
  });
});
