import { beforeEach, describe, expect, it } from "vitest";
import { pathItem } from "./mediaSource";
import { currentMediaItem, useMediaViewerStore } from "./mediaViewerStore";

const A = pathItem("D:/a.png", "image");
const B = pathItem("D:/b.png", "image");
const C = pathItem("D:/c.png", "image");

function state() {
  return useMediaViewerStore.getState();
}

beforeEach(() => {
  state().close();
});

describe("mediaViewerStore", () => {
  it("stops at both ends instead of wrapping", () => {
    state().show([A, B], 0, "t");
    state().prev();
    expect(currentMediaItem(state())).toBe(A);
    state().next();
    state().next();
    expect(currentMediaItem(state())).toBe(B);
  });

  it("clamps the start index and resets on close", () => {
    state().show([A, B], 9, "t");
    expect(state().index).toBe(1);
    state().close();
    expect(currentMediaItem(state())).toBeNull();
    expect(state().threadId).toBeNull();
  });

  it("keeps the current item when the list refreshes", () => {
    state().show([A, B], 1, "t");
    state().setItems([C, A, B]);
    expect(state().index).toBe(2);
    expect(currentMediaItem(state())).toBe(B);
  });

  it("enters edit mode only for images and locks navigation while editing", () => {
    state().show([A, B], 0, "t");
    state().enterEdit();
    expect(state().editMode).toBe(true);
    state().next();
    expect(state().index).toBe(0);
    state().exitEdit();
    state().next();
    expect(state().index).toBe(1);
    state().enterEdit();
    state().show([A], 0, "t");
    expect(state().editMode).toBe(false);
  });

  it("ignores enterEdit for videos", () => {
    state().show([pathItem("D:/v.mp4", "video")], 0, null);
    state().enterEdit();
    expect(state().editMode).toBe(false);
  });

  it("keeps the old list when the current item disappears", () => {
    state().show([A, B], 0, "t");
    state().setItems([C]);
    expect(state().items).toEqual([A, B]);
    expect(currentMediaItem(state())).toBe(A);
  });
});
