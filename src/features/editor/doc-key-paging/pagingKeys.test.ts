import { describe, expect, it } from "vitest";
import { PAGE_STEP } from "./constants";
import { isComposingKey, pageStepForKey, resolvePageIndex } from "./pagingKeys";

const NO_MODS = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };

function key(k: string, mods: Partial<typeof NO_MODS> = {}) {
  return { key: k, ...NO_MODS, ...mods };
}

describe("pageStepForKey", () => {
  it.each([
    ["ArrowLeft", PAGE_STEP.PREV],
    ["ArrowUp", PAGE_STEP.PREV],
    ["PageUp", PAGE_STEP.PREV],
    ["ArrowRight", PAGE_STEP.NEXT],
    ["ArrowDown", PAGE_STEP.NEXT],
    ["PageDown", PAGE_STEP.NEXT],
    [" ", PAGE_STEP.NEXT],
    ["Home", PAGE_STEP.FIRST],
    ["End", PAGE_STEP.LAST],
  ])("maps %j to %s", (k, step) => {
    expect(pageStepForKey(key(k))).toBe(step);
  });

  it("Shift+Space goes back one page, other Shift combos are left alone", () => {
    expect(pageStepForKey(key(" ", { shiftKey: true }))).toBe(PAGE_STEP.PREV);
    expect(pageStepForKey(key("ArrowRight", { shiftKey: true }))).toBeNull();
  });

  it("leaves Ctrl / Alt / Meta combos and unrelated keys to others", () => {
    expect(pageStepForKey(key("ArrowRight", { ctrlKey: true }))).toBeNull();
    expect(pageStepForKey(key("ArrowRight", { altKey: true }))).toBeNull();
    expect(pageStepForKey(key("End", { metaKey: true }))).toBeNull();
    expect(pageStepForKey(key("a"))).toBeNull();
    expect(pageStepForKey(key("Enter"))).toBeNull();
  });
});

describe("resolvePageIndex", () => {
  it("moves one step and clamps at both ends", () => {
    expect(resolvePageIndex(PAGE_STEP.NEXT, 0, 3)).toBe(1);
    expect(resolvePageIndex(PAGE_STEP.NEXT, 2, 3)).toBe(2);
    expect(resolvePageIndex(PAGE_STEP.PREV, 1, 3)).toBe(0);
    expect(resolvePageIndex(PAGE_STEP.PREV, 0, 3)).toBe(0);
    expect(resolvePageIndex(PAGE_STEP.FIRST, 2, 3)).toBe(0);
    expect(resolvePageIndex(PAGE_STEP.LAST, 0, 3)).toBe(2);
  });

  it("returns -1 for an empty document", () => {
    expect(resolvePageIndex(PAGE_STEP.NEXT, 0, 0)).toBe(-1);
  });
});

describe("isComposingKey", () => {
  it("detects IME composition by flag or by the process keyCode", () => {
    expect(isComposingKey({ isComposing: true, keyCode: 0 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 39 })).toBe(false);
  });
});
