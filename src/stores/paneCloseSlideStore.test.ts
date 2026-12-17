// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PANE_CLOSE_SLIDE_MS,
  PANE_LEAF_ATTR,
  slidePaneClosed,
  usePaneCloseSlideStore,
} from "./paneCloseSlideStore";
import type { WorkspaceLeafId } from "./workspaceLayoutTree";

const LEAF = "plugin:demo:main" as WorkspaceLeafId;

function mountLeaf(width: number) {
  const el = document.createElement("div");
  el.setAttribute(PANE_LEAF_ATTR, LEAF);
  el.getBoundingClientRect = () => ({ width, height: 400 }) as DOMRect;
  document.body.appendChild(el);
}

describe("slidePaneClosed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    usePaneCloseSlideStore.setState({ closing: new Set(), sliding: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("不在屏幕上的块直接移除，不登记关闭", () => {
    const commit = vi.fn();
    expect(slidePaneClosed(LEAF, commit)).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
    expect(usePaneCloseSlideStore.getState().closing.size).toBe(0);
  });

  it("被藏起（尺寸为 0）的块同样直接移除", () => {
    mountLeaf(0);
    const commit = vi.fn();
    slidePaneClosed(LEAF, commit);
    expect(commit).toHaveBeenCalledOnce();
  });

  it("在屏幕上的块先登记关闭，滑出结束后才移除并撤登记", () => {
    mountLeaf(320);
    const commit = vi.fn();
    expect(slidePaneClosed(LEAF, commit)).toBe(true);
    expect(commit).not.toHaveBeenCalled();
    expect(usePaneCloseSlideStore.getState().closing.has(LEAF)).toBe(true);

    vi.advanceTimersByTime(PANE_CLOSE_SLIDE_MS);
    expect(commit).toHaveBeenCalledOnce();
    expect(usePaneCloseSlideStore.getState().closing.has(LEAF)).toBe(false);
  });

  it("滑出途中重复关闭只认第一次", () => {
    mountLeaf(320);
    const first = vi.fn();
    const second = vi.fn();
    slidePaneClosed(LEAF, first);
    expect(slidePaneClosed(LEAF, second)).toBe(false);
    vi.advanceTimersByTime(PANE_CLOSE_SLIDE_MS);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });
});
