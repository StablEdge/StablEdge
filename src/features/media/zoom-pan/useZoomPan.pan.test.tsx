/**
 * 滚轮改成缩放后（用户 11-17 11:45），放大后靠拖动平移：
 * 左键拖动只在图片超出视口时生效，中键随时可拖；拖动不影响点留白关闭、浮条按钮和右键菜单。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ZoomPanHarness,
  canvasPadding,
  canvasViewport,
  layoutCanvas,
  zoomLabel,
} from "./__fixtures__/zoomPanHarness";

const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;

function zoomInOnce() {
  fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
}

function drag(target: Element, button: number, from: [number, number], to: [number, number]) {
  const pointerId = 5;
  fireEvent.pointerDown(target, { button, pointerId, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(target, { pointerId, clientX: to[0], clientY: to[1] });
}

describe("useZoomPan 拖动平移", () => {
  it("图片超出视口后左键拖动平移；移动没过阈值不算拖动", () => {
    render(<ZoomPanHarness />);
    layoutCanvas();
    const viewport = canvasViewport();
    expect(viewport).not.toHaveClass("cursor-grab");
    zoomInOnce();
    expect(zoomLabel()).toBe("pic.png · 125% · 0°");
    expect(viewport).toHaveClass("cursor-grab");

    viewport.scrollLeft = 50;
    viewport.scrollTop = 40;
    drag(viewport, LEFT, [100, 100], [102, 101]);
    expect(viewport.scrollLeft).toBe(50);
    expect(viewport).not.toHaveClass("cursor-grabbing");

    fireEvent.pointerMove(viewport, { pointerId: 5, clientX: 70, clientY: 80 });
    expect(viewport).toHaveClass("cursor-grabbing");
    expect(viewport.scrollLeft).toBe(80);
    expect(viewport.scrollTop).toBe(60);
    fireEvent.pointerUp(viewport, { pointerId: 5 });
    expect(viewport).not.toHaveClass("cursor-grabbing");
    expect(viewport).toHaveClass("cursor-grab");
  });

  it("图片没超出视口时左键不平移，中键照常平移", () => {
    render(<ZoomPanHarness />);
    layoutCanvas();
    const viewport = canvasViewport();
    viewport.scrollLeft = 10;
    drag(viewport, LEFT, [100, 100], [60, 100]);
    expect(viewport.scrollLeft).toBe(10);
    fireEvent.pointerUp(viewport, { pointerId: 5 });

    drag(viewport, MIDDLE, [100, 100], [60, 100]);
    expect(viewport.scrollLeft).toBe(50);
    fireEvent.pointerUp(viewport, { pointerId: 5 });
  });

  it("在留白处拖动松手不算点击（查看器不关闭），没拖动的单击照常", () => {
    const onBackdropClick = vi.fn();
    render(<ZoomPanHarness onBackdropClick={onBackdropClick} />);
    layoutCanvas();
    zoomInOnce();
    const padding = canvasPadding();

    drag(padding, LEFT, [100, 100], [60, 70]);
    fireEvent.pointerUp(padding, { pointerId: 5 });
    fireEvent.click(padding);
    expect(onBackdropClick).not.toHaveBeenCalled();

    fireEvent.pointerDown(padding, { button: LEFT, pointerId: 6, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(padding, { pointerId: 6 });
    fireEvent.click(padding);
    expect(onBackdropClick).toHaveBeenCalledTimes(1);
  });

  it("在浮条按钮上按下左键不开始平移，按钮照常可点", () => {
    render(<ZoomPanHarness />);
    layoutCanvas();
    zoomInOnce();
    const viewport = canvasViewport();
    viewport.scrollLeft = 50;
    const zoomOut = screen.getByRole("button", { name: "preview.zoomOut" });
    drag(zoomOut, LEFT, [100, 100], [40, 100]);
    fireEvent.pointerMove(viewport, { pointerId: 5, clientX: 40, clientY: 100 });
    expect(viewport.scrollLeft).toBe(50);
    expect(viewport).not.toHaveClass("cursor-grabbing");
    fireEvent.click(zoomOut);
    expect(zoomLabel()).toBe("pic.png · 100% · 0°");
  });

  it("右键不平移，右键菜单事件不被拦", () => {
    render(<ZoomPanHarness />);
    layoutCanvas();
    zoomInOnce();
    const viewport = canvasViewport();
    viewport.scrollLeft = 50;
    drag(viewport, RIGHT, [100, 100], [40, 100]);
    expect(viewport.scrollLeft).toBe(50);
    expect(fireEvent.contextMenu(viewport)).toBe(true);
  });
});
