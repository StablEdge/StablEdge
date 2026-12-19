import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImagePreview } from "./ImagePreview";

vi.mock("../../../platform/os", () => ({ isMacOS: () => true }));

function gesture(target: Element, type: string, scale: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { scale, clientX: 20, clientY: 20 });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** 模拟 WebKit 里已解码的图：load 在重置 effect 之前就触发过了，之后不会再有 load。 */
function pretendImagesAlreadyDecoded(width: number, height: number) {
  const proto = HTMLImageElement.prototype;
  vi.spyOn(proto, "complete", "get").mockReturnValue(true);
  vi.spyOn(proto, "naturalWidth", "get").mockReturnValue(width);
  vi.spyOn(proto, "naturalHeight", "get").mockReturnValue(height);
}

/** macOS 触控板捏合与 Cmd+滚轮（保护清单 §45）。 */
describe("ImagePreview on macOS", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sizes an already-decoded image without a load event, so zoom actually resizes it", () => {
    pretendImagesAlreadyDecoded(2853, 2007);
    render(<ImagePreview dataUrl="data:image/png;base64,yyy" name="big.png" />);
    const image = screen.getByRole("img", { name: "big.png" });
    const before = parseFloat(image.style.width);
    expect(before).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
    expect(parseFloat(image.style.width)).toBeCloseTo(before * 1.25);
  });

  it("zooms with WebKit pinch gestures relative to the starting zoom", () => {
    render(<ImagePreview dataUrl="data:image/png;base64,xxx" name="shot.png" />);
    const viewport = screen.getByTestId("editor-image-preview");

    expect(gesture(viewport, "gesturestart", 1).defaultPrevented).toBe(true);
    gesture(viewport, "gesturechange", 2);
    expect(viewport).toHaveAttribute("aria-label", "shot.png · 200% · 0°");
    // 手势进行中同时到来的 Ctrl+滚轮不重复缩放。
    fireEvent.wheel(viewport, { deltaY: -10, clientX: 20, clientY: 20, ctrlKey: true });
    expect(viewport).toHaveAttribute("aria-label", "shot.png · 200% · 0°");
    gesture(viewport, "gesturechange", 3);
    expect(viewport).toHaveAttribute("aria-label", "shot.png · 300% · 0°");
    gesture(viewport, "gestureend", 3);
  });

  it("makes small Ctrl+wheel pinch deltas responsive and caps a mouse notch", () => {
    render(<ImagePreview dataUrl="data:image/png;base64,xxx" name="shot.png" />);
    const viewport = screen.getByTestId("editor-image-preview");

    fireEvent.wheel(viewport, { deltaY: -10, clientX: 20, clientY: 20, ctrlKey: true });
    expect(viewport).toHaveAttribute("aria-label", "shot.png · 111% · 0°");
    fireEvent.wheel(viewport, { deltaY: 1000, clientX: 20, clientY: 20, metaKey: true });
    expect(viewport).toHaveAttribute("aria-label", "shot.png · 82% · 0°");
  });
});
