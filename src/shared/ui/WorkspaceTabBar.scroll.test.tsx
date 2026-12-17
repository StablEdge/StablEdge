import { fireEvent, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceTabBar, type WorkspaceTabItem } from "./WorkspaceTabBar";

const tabs: WorkspaceTabItem[] = Array.from({ length: 6 }, (_, index) => ({
  id: `tab-${index}`,
  title: `Tab ${index}`,
  active: index === 0,
}));

describe("WorkspaceTabBar horizontal scrollbar", () => {
  it("supports track seeking, enlarged drag state, pointer capture and boundaries", async () => {
    const { container } = render(
      <WorkspaceTabBar tabs={tabs} onSelect={vi.fn()} onClose={vi.fn()} closeTitle="Close" />,
    );
    const scroller = container.querySelector<HTMLElement>(".sd-workspaceTabScroller")!;
    setScrollableGeometry(scroller, 1000, 200, 0);
    fireEvent.scroll(scroller);

    const track = await waitFor(() => {
      const element = container.querySelector<HTMLDivElement>("[data-workspace-tab-scroll-track]");
      expect(element).not.toBeNull();
      return element!;
    });
    const thumb = track.querySelector<HTMLElement>("[data-workspace-tab-scroll-thumb]")!;
    Object.defineProperty(track, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, right: 200, width: 200 }),
    });
    Object.defineProperty(thumb, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, right: 40, width: 40 }),
    });
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    track.setPointerCapture = setPointerCapture;
    track.hasPointerCapture = vi.fn(() => true);
    track.releasePointerCapture = releasePointerCapture;

    fireEvent.pointerDown(track, { pointerId: 7, button: 0, clientX: 100 });
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(scroller.scrollLeft).toBe(400);
    expect(track).toHaveClass("h-3", "opacity-100");
    expect(track.firstElementChild).toHaveClass("h-[7px]");

    fireEvent.pointerMove(track, { pointerId: 7, clientX: 300 });
    expect(scroller.scrollLeft).toBe(800);
    fireEvent.pointerUp(track, { pointerId: 7 });
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(track).toHaveClass("h-2");

    fireEvent.pointerMove(track, { pointerId: 7, clientX: -100 });
    expect(scroller.scrollLeft).toBe(800);
  });

  it("keeps the pointer offset while dragging the thumb", async () => {
    const { container } = render(
      <WorkspaceTabBar tabs={tabs} onSelect={vi.fn()} onClose={vi.fn()} closeTitle="Close" />,
    );
    const scroller = container.querySelector<HTMLElement>(".sd-workspaceTabScroller")!;
    setScrollableGeometry(scroller, 1000, 200, 200);
    fireEvent.scroll(scroller);

    const track = await waitFor(() => {
      const element = container.querySelector<HTMLDivElement>("[data-workspace-tab-scroll-track]");
      expect(element).not.toBeNull();
      return element!;
    });
    const thumb = track.querySelector<HTMLElement>("[data-workspace-tab-scroll-thumb]")!;
    Object.defineProperty(track, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, right: 200, width: 200 }),
    });
    Object.defineProperty(thumb, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 40, right: 80, width: 40 }),
    });
    track.setPointerCapture = vi.fn();
    track.hasPointerCapture = vi.fn(() => false);

    fireEvent.pointerDown(thumb, { pointerId: 8, button: 0, clientX: 50 });
    fireEvent.pointerMove(track, { pointerId: 8, clientX: 90 });

    expect(scroller.scrollLeft).toBe(400);
    fireEvent.pointerCancel(track, { pointerId: 8 });
  });
});

function setScrollableGeometry(
  scroller: HTMLElement,
  scrollWidth: number,
  clientWidth: number,
  scrollLeft: number,
) {
  Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(scroller, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(scroller, "scrollLeft", {
    configurable: true,
    writable: true,
    value: scrollLeft,
  });
}
