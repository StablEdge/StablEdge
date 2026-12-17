import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getBrowserOverlaySuspendedSnapshot,
  resetBrowserOverlaySuspend,
} from "../../../stores/browserOverlaySuspend";
import { POPOVER_Z_INDEX } from "../modalConstants";
import { FLOATING_WINDOW_Z_INDEX } from "./constants";
import {
  clampFloatingWindowRect,
  type FloatingWindowPoint,
  type FloatingWindowSize,
} from "./floatingWindowGeometry";
import { FloatingWindowShell } from "./FloatingWindowShell";
import { OVERLAY_TIER, OverlayTierContext } from "./overlayTier";

const MODAL_Z_INDEX = 100;
const MIN_SIZE = { width: 200, height: 150 };
const original = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function resizeViewport(width: number, height: number) {
  setViewport(width, height);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

interface HarnessProps {
  initialPosition: FloatingWindowPoint;
  initialSize: FloatingWindowSize;
  onPositionChange?: (position: FloatingWindowPoint) => void;
  onSizeChange?: (size: FloatingWindowSize) => void;
  viewportInset?: { top?: number; right?: number; bottom?: number; left?: number };
}

function Harness({
  initialPosition,
  initialSize,
  onPositionChange,
  onSizeChange,
  viewportInset,
}: HarnessProps) {
  const [position, setPosition] = useState(initialPosition);
  const [size, setSize] = useState(initialSize);
  return (
    <div data-testid="host" style={{ overflow: "hidden", width: 10, height: 10 }}>
      <FloatingWindowShell
        position={position}
        size={size}
        minSize={MIN_SIZE}
        viewportInset={viewportInset}
        ariaLabel="builder"
        onPositionChange={(next) => {
          onPositionChange?.(next);
          setPosition(next);
        }}
        onSizeChange={(next) => {
          onSizeChange?.(next);
          setSize(next);
        }}
      >
        <div data-floating-window-drag-handle="">
          <span>title</span>
          <button type="button">tab-action</button>
        </div>
        <p>content</p>
      </FloatingWindowShell>
    </div>
  );
}

function windowEl(): HTMLElement {
  return screen.getByRole("dialog", { name: "builder" });
}

function rectOf(element: HTMLElement) {
  return {
    left: Number.parseFloat(element.style.left),
    top: Number.parseFloat(element.style.top),
    width: Number.parseFloat(element.style.width),
    height: Number.parseFloat(element.style.height),
  };
}

function resizeHandle(): HTMLElement {
  const handle = windowEl().querySelector<HTMLElement>("[data-floating-window-resize-handle]");
  if (!handle) throw new Error("resize handle missing");
  return handle;
}

beforeEach(() => setViewport(1024, 768));
afterEach(() => setViewport(original.width, original.height));

describe("FloatingWindowShell", () => {
  it("portals to body as a fixed window below modals and popovers", () => {
    render(
      <Harness initialPosition={{ x: 40, y: 50 }} initialSize={{ width: 300, height: 200 }} />,
    );
    const win = windowEl();
    expect(screen.getByTestId("host")).not.toContainElement(win);
    expect(document.body).toContainElement(win);
    expect(win.style.position).toBe("fixed");
    expect(win).toHaveAttribute("data-window-control", "true");
    expect(win).toHaveAttribute("aria-modal", "false");
    expect(Number(win.style.zIndex)).toBe(FLOATING_WINDOW_Z_INDEX);
    expect(FLOATING_WINDOW_Z_INDEX).toBeLessThan(MODAL_Z_INDEX);
    expect(FLOATING_WINDOW_Z_INDEX).toBeLessThan(POPOVER_Z_INDEX);
    expect(rectOf(win)).toEqual({ left: 40, top: 50, width: 300, height: 200 });
  });

  it("suspends native browser views only while dragging, resumes on release", async () => {
    resetBrowserOverlaySuspend();
    render(
      <Harness initialPosition={{ x: 40, y: 50 }} initialSize={{ width: 300, height: 200 }} />,
    );
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(false);
    fireEvent.pointerDown(screen.getByText("title"), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 30, clientY: 30 });
    expect(getBrowserOverlaySuspendedSnapshot()).toBe(true);
    fireEvent.pointerUp(window, { clientX: 30, clientY: 30 });
    // 恢复要等子视图重新显示的异步结果。
    await waitFor(() => expect(getBrowserOverlaySuspendedSnapshot()).toBe(false));
  });

  it("raises above the surrounding popover when opened inside one", () => {
    render(
      <OverlayTierContext.Provider value={OVERLAY_TIER.RAISED}>
        <Harness initialPosition={{ x: 0, y: 0 }} initialSize={{ width: 300, height: 200 }} />
      </OverlayTierContext.Provider>,
    );
    expect(Number(windowEl().style.zIndex)).toBeGreaterThan(POPOVER_Z_INDEX);
  });

  it("clamps an out-of-viewport rect into the viewport before showing it", () => {
    setViewport(800, 600);
    render(
      <Harness initialPosition={{ x: 700, y: 550 }} initialSize={{ width: 300, height: 200 }} />,
    );
    expect(rectOf(windowEl())).toEqual({ left: 500, top: 400, width: 300, height: 200 });
  });

  it("keeps clear of viewport insets and shrinks to fit a too-small viewport", () => {
    setViewport(400, 300);
    render(
      <Harness
        initialPosition={{ x: -50, y: 0 }}
        initialSize={{ width: 900, height: 900 }}
        viewportInset={{ top: 36, right: 8, bottom: 8, left: 8 }}
      />,
    );
    expect(rectOf(windowEl())).toEqual({ left: 8, top: 36, width: 384, height: 256 });
  });

  it("re-clamps after a window resize without losing the requested rect", () => {
    render(
      <Harness initialPosition={{ x: 600, y: 400 }} initialSize={{ width: 300, height: 200 }} />,
    );
    expect(rectOf(windowEl())).toMatchObject({ left: 600, top: 400 });

    resizeViewport(700, 500);
    expect(rectOf(windowEl())).toEqual({ left: 400, top: 300, width: 300, height: 200 });

    resizeViewport(1024, 768);
    expect(rectOf(windowEl())).toMatchObject({ left: 600, top: 400 });
  });

  it("drags by the handle, previews locally and commits once on release", () => {
    const onPositionChange = vi.fn();
    render(
      <Harness
        initialPosition={{ x: 100, y: 100 }}
        initialSize={{ width: 300, height: 200 }}
        onPositionChange={onPositionChange}
      />,
    );
    fireEvent.pointerDown(screen.getByText("title"), { button: 0, clientX: 120, clientY: 110 });
    fireEvent.pointerMove(window, { clientX: 170, clientY: 140 });
    expect(rectOf(windowEl())).toMatchObject({ left: 150, top: 130 });
    expect(windowEl()).toHaveAttribute("data-floating-window-interaction", "dragging");
    expect(onPositionChange).not.toHaveBeenCalled();

    fireEvent.pointerUp(window, { clientX: 170, clientY: 140 });
    expect(onPositionChange).toHaveBeenCalledOnce();
    expect(onPositionChange).toHaveBeenCalledWith({ x: 150, y: 130 });
    expect(windowEl()).toHaveAttribute("data-floating-window-interaction", "idle");
  });

  it("clamps dragging at the viewport edges", () => {
    const onPositionChange = vi.fn();
    render(
      <Harness
        initialPosition={{ x: 100, y: 100 }}
        initialSize={{ width: 300, height: 200 }}
        onPositionChange={onPositionChange}
      />,
    );
    fireEvent.pointerDown(screen.getByText("title"), { button: 0, clientX: 110, clientY: 110 });
    fireEvent.pointerMove(window, { clientX: 5000, clientY: -5000 });
    fireEvent.pointerUp(window);
    expect(onPositionChange).toHaveBeenLastCalledWith({ x: 724, y: 0 });
  });

  it("ignores presses on controls inside the handle, on content and with other buttons", () => {
    const onPositionChange = vi.fn();
    render(
      <Harness
        initialPosition={{ x: 100, y: 100 }}
        initialSize={{ width: 300, height: 200 }}
        onPositionChange={onPositionChange}
      />,
    );
    for (const [target, button] of [
      [screen.getByRole("button", { name: "tab-action" }), 0],
      [screen.getByText("content"), 0],
      [screen.getByText("title"), 2],
    ] as const) {
      fireEvent.pointerDown(target, { button, clientX: 110, clientY: 110 });
      fireEvent.pointerMove(window, { clientX: 300, clientY: 300 });
      fireEvent.pointerUp(window);
    }
    expect(onPositionChange).not.toHaveBeenCalled();
    expect(rectOf(windowEl())).toMatchObject({ left: 100, top: 100 });
  });

  it("resizes from the corner, respecting the minimum size and the viewport room", () => {
    const onSizeChange = vi.fn();
    const onPositionChange = vi.fn();
    render(
      <Harness
        initialPosition={{ x: 100, y: 100 }}
        initialSize={{ width: 300, height: 200 }}
        onSizeChange={onSizeChange}
        onPositionChange={onPositionChange}
      />,
    );
    fireEvent.pointerDown(resizeHandle(), { button: 0, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(window, { clientX: 500, clientY: 350 });
    expect(windowEl()).toHaveAttribute("data-floating-window-interaction", "resizing");
    fireEvent.pointerUp(window);
    expect(onSizeChange).toHaveBeenLastCalledWith({ width: 400, height: 250 });
    expect(onPositionChange).not.toHaveBeenCalled();

    fireEvent.pointerDown(resizeHandle(), { button: 0, clientX: 500, clientY: 350 });
    fireEvent.pointerMove(window, { clientX: 0, clientY: 0 });
    fireEvent.pointerUp(window);
    expect(onSizeChange).toHaveBeenLastCalledWith(MIN_SIZE);

    fireEvent.pointerDown(resizeHandle(), { button: 0, clientX: 300, clientY: 250 });
    fireEvent.pointerMove(window, { clientX: 5000, clientY: 5000 });
    fireEvent.pointerUp(window);
    expect(onSizeChange).toHaveBeenLastCalledWith({ width: 924, height: 668 });
    expect(rectOf(windowEl())).toEqual({ left: 100, top: 100, width: 924, height: 668 });
  });

  it("stays open on outside presses and Escape", () => {
    const onPositionChange = vi.fn();
    render(
      <Harness
        initialPosition={{ x: 10, y: 10 }}
        initialSize={{ width: 300, height: 200 }}
        onPositionChange={onPositionChange}
      />,
    );
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(windowEl()).toBeInTheDocument();
    expect(onPositionChange).not.toHaveBeenCalled();
  });

  it("neither steals focus on mount nor returns it on unmount", () => {
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    outside.focus();

    const view = render(
      <Harness initialPosition={{ x: 10, y: 10 }} initialSize={{ width: 300, height: 200 }} />,
    );
    expect(outside).toHaveFocus();

    screen.getByRole("button", { name: "tab-action" }).focus();
    view.unmount();
    expect(outside).not.toHaveFocus();
    outside.remove();
  });

  it("stops listening for the pointer after unmounting mid-drag", () => {
    const onPositionChange = vi.fn();
    const view = render(
      <Harness
        initialPosition={{ x: 100, y: 100 }}
        initialSize={{ width: 300, height: 200 }}
        onPositionChange={onPositionChange}
      />,
    );
    fireEvent.pointerDown(screen.getByText("title"), { button: 0, clientX: 110, clientY: 110 });
    view.unmount();
    fireEvent.pointerMove(window, { clientX: 300, clientY: 300 });
    fireEvent.pointerUp(window);
    expect(onPositionChange).not.toHaveBeenCalled();
  });
});

describe("clampFloatingWindowRect", () => {
  const bounds = {
    viewport: { width: 1000, height: 800 },
    insets: { top: 36, right: 8, bottom: 8, left: 8 },
    minSize: { width: 380, height: 360 },
    maxSize: { width: 760 },
  };

  it("enforces minimum and maximum sizes when there is room", () => {
    expect(
      clampFloatingWindowRect(
        { position: { x: 20, y: 40 }, size: { width: 10, height: 10 } },
        bounds,
      ),
    ).toEqual({ position: { x: 20, y: 40 }, size: { width: 380, height: 360 } });
    expect(
      clampFloatingWindowRect(
        { position: { x: 20, y: 40 }, size: { width: 5000, height: 500 } },
        bounds,
      ).size,
    ).toEqual({ width: 760, height: 500 });
  });

  it("falls back to the inset origin for non-finite input", () => {
    expect(
      clampFloatingWindowRect(
        {
          position: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
          size: { width: 400, height: 400 },
        },
        bounds,
      ).position,
    ).toEqual({ x: 8, y: 36 });
  });
});
