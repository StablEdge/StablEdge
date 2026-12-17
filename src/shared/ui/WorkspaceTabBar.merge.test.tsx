import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceTabBar, type WorkspaceTabItem } from "./WorkspaceTabBar";
import { resolveTabDropZone, TAB_MERGE_CENTER_RATIO, TAB_MERGE_HOVER_MS } from "./tabDropGeometry";

const TAB_WIDTH = 100;
const tabs: WorkspaceTabItem[] = [
  { id: "a", title: "A", active: true },
  { id: "b", title: "B", active: false },
];

function rectAt(left: number): DOMRect {
  return {
    left,
    right: left + TAB_WIDTH,
    top: 0,
    bottom: 32,
    width: TAB_WIDTH,
    height: 32,
    x: left,
    y: 0,
    toJSON: () => ({}),
  };
}

function setup(canMergeOk = true) {
  const onReorder = vi.fn();
  const onMergeDrop = vi.fn();
  const onMergeHover = vi.fn();
  const canMerge = vi.fn(() =>
    canMergeOk ? { ok: true } : { ok: false, reasonKey: "masterSlave.error.depth" },
  );
  const { container } = render(
    <WorkspaceTabBar
      tabs={tabs}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onReorder={onReorder}
      closeTitle="Close"
      merge={{ canMerge, onMergeDrop, onMergeHover }}
    />,
  );
  const tabEls = Array.from(container.querySelectorAll<HTMLElement>("[data-workspace-tab-id]"));
  tabEls.forEach((el, i) => {
    el.getBoundingClientRect = () => rectAt(i * TAB_WIDTH);
    el.setPointerCapture = vi.fn();
    el.hasPointerCapture = vi.fn(() => false);
    el.releasePointerCapture = vi.fn();
  });
  // jsdom 没有布局：按横坐标把命中落到对应标签。
  document.elementFromPoint = (x: number) => tabEls[Math.floor(x / TAB_WIDTH)] ?? null;
  return { tabEls, onReorder, onMergeDrop, onMergeHover, canMerge };
}

/** 从 a 拖到 x，经过阈值移动。 */
function dragTo(el: HTMLElement, x: number) {
  fireEvent.pointerDown(el, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  fireEvent.pointerMove(el, { clientX: x, clientY: 10, pointerId: 1 });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("resolveTabDropZone", () => {
  const rect = { left: 0, width: TAB_WIDTH };
  it("中间一半为合并区，两侧各 25% 走排序", () => {
    expect(resolveTabDropZone(10, rect, TAB_MERGE_CENTER_RATIO)).toBe("before");
    expect(resolveTabDropZone(30, rect, TAB_MERGE_CENTER_RATIO)).toBe("merge");
    expect(resolveTabDropZone(70, rect, TAB_MERGE_CENTER_RATIO)).toBe("merge");
    expect(resolveTabDropZone(90, rect, TAB_MERGE_CENTER_RATIO)).toBe("after");
  });
  it("ratio 为 0 时退化为左右两半", () => {
    expect(resolveTabDropZone(49, rect, 0)).toBe("before");
    expect(resolveTabDropZone(51, rect, 0)).toBe("after");
  });
});

describe("WorkspaceTabBar 合并拖拽", () => {
  it("中区停留满阈值后合并，松手调 onMergeDrop 而非排序", () => {
    const { tabEls, onReorder, onMergeDrop, onMergeHover } = setup();
    dragTo(tabEls[0], 150);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS - 1));
    expect(tabEls[1].dataset.mergeTarget).toBeUndefined();
    act(() => vi.advanceTimersByTime(1));
    expect(tabEls[1].dataset.mergeTarget).toBe("ok");
    expect(onMergeHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceId: "a", targetId: "b" }),
    );
    fireEvent.pointerUp(tabEls[0], { clientX: 150, clientY: 10, pointerId: 1 });
    expect(onMergeDrop).toHaveBeenCalledWith("a", "b");
    expect(onReorder).not.toHaveBeenCalled();
    expect(onMergeHover).toHaveBeenLastCalledWith(null);
  });

  it("未满阈值松手仍按排序处理", () => {
    const { tabEls, onReorder, onMergeDrop } = setup();
    dragTo(tabEls[0], 140);
    fireEvent.pointerUp(tabEls[0], { clientX: 140, clientY: 10, pointerId: 1 });
    expect(onMergeDrop).not.toHaveBeenCalled();
    expect(onReorder).toHaveBeenCalledWith("a", "b", "before");
  });

  it("两侧区域只排序不计时", () => {
    const { tabEls, onReorder, canMerge } = setup();
    dragTo(tabEls[0], 190);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS * 2));
    expect(canMerge).not.toHaveBeenCalled();
    fireEvent.pointerUp(tabEls[0], { clientX: 190, clientY: 10, pointerId: 1 });
    expect(onReorder).toHaveBeenCalledWith("a", "b", "after");
  });

  it("canMerge 拒绝时标红且松手不执行", () => {
    const { tabEls, onReorder, onMergeDrop, onMergeHover } = setup(false);
    dragTo(tabEls[0], 150);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS));
    expect(tabEls[1].dataset.mergeTarget).toBe("bad");
    expect(onMergeHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ verdict: { ok: false, reasonKey: "masterSlave.error.depth" } }),
    );
    fireEvent.pointerUp(tabEls[0], { clientX: 150, clientY: 10, pointerId: 1 });
    expect(onMergeDrop).not.toHaveBeenCalled();
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("Esc 取消整次拖拽", () => {
    const { tabEls, onReorder, onMergeDrop } = setup();
    dragTo(tabEls[0], 150);
    act(() => vi.advanceTimersByTime(TAB_MERGE_HOVER_MS));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(tabEls[1].dataset.mergeTarget).toBeUndefined();
    fireEvent.pointerUp(tabEls[0], { clientX: 150, clientY: 10, pointerId: 1 });
    expect(onMergeDrop).not.toHaveBeenCalled();
    expect(onReorder).not.toHaveBeenCalled();
  });
});
