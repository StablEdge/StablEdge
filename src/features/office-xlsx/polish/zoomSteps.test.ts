import { describe, expect, it } from "vitest";
import {
  accumulateWheel,
  anchoredLogicalScroll,
  anchoredScroll,
  clampZoom,
  sliderToZoom,
  stepZoom,
  stepZoomBy,
  wheelDeltaPx,
  zoomPercent,
  zoomToSlider,
} from "./zoomSteps";

describe("anchoredLogicalScroll", () => {
  it("keeps the logical point under the pointer when scroll is in zoom-1 pixels", () => {
    const input = {
      oldZoom: 1,
      newZoom: 2,
      scrollLeft: 100,
      scrollTop: 40,
      pointerX: 200,
      pointerY: 80,
    };
    const out = anchoredLogicalScroll(input);
    // 指针下的逻辑点：100 + 200 / 1 = 300；缩放后 300 - 200 / 2 = 200
    expect(out).toEqual({ scrollLeft: 200, scrollTop: 80 });
    expect(out.scrollLeft + input.pointerX / input.newZoom).toBe(
      input.scrollLeft + input.pointerX / input.oldZoom,
    );
  });

  it("never scrolls before the sheet origin", () => {
    expect(
      anchoredLogicalScroll({
        oldZoom: 2,
        newZoom: 0.5,
        scrollLeft: 0,
        scrollTop: 0,
        pointerX: 10,
        pointerY: 10,
      }),
    ).toEqual({ scrollLeft: 0, scrollTop: 0 });
  });
});

describe("clampZoom", () => {
  it("clamps to 10%..400% and rounds to hundredths", () => {
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(1.234)).toBe(1.23);
  });

  it("falls back to 100% for non-finite input", () => {
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe("stepZoom", () => {
  it("moves to the neighbouring preset", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(0.67, 1)).toBe(0.75);
  });

  it("snaps an off-preset value to the nearest preset in that direction", () => {
    expect(stepZoom(1.05, 1)).toBe(1.1);
    expect(stepZoom(1.05, -1)).toBe(1);
  });

  it("stays at the limits", () => {
    expect(stepZoom(4, 1)).toBe(4);
    expect(stepZoom(0.1, -1)).toBe(0.1);
  });

  it("walks several steps and stops at the limit", () => {
    expect(stepZoomBy(1, 2)).toBe(1.25);
    expect(stepZoomBy(1, -3)).toBe(0.75);
    expect(stepZoomBy(3, 10)).toBe(4);
    expect(stepZoomBy(1, 0)).toBe(1);
  });
});

describe("wheel accumulation", () => {
  it("converts line and page delta modes to pixels", () => {
    expect(wheelDeltaPx(3, 1)).toBe(120);
    expect(wheelDeltaPx(1, 2)).toBe(800);
    expect(wheelDeltaPx(53, 0)).toBe(53);
  });

  it("scrolling up zooms in one step per 100 px", () => {
    expect(accumulateWheel(0, -100, 0)).toEqual({ steps: 1, pending: 0 });
    expect(accumulateWheel(0, 250, 0)).toEqual({ steps: -2, pending: -50 });
  });

  it("accumulates small trackpad deltas", () => {
    let state = { steps: 0, pending: 0 };
    let total = 0;
    for (let i = 0; i < 5; i += 1) {
      state = accumulateWheel(state.pending, -30, 0);
      total += state.steps;
    }
    expect(total).toBe(1);
    expect(state.pending).toBe(50);
  });

  it("drops the leftover when the direction flips", () => {
    expect(accumulateWheel(80, 30, 0)).toEqual({ steps: 0, pending: -30 });
  });
});

describe("anchoredScroll", () => {
  it("keeps the point under the pointer in place", () => {
    const out = anchoredScroll({
      oldZoom: 1,
      newZoom: 2,
      scrollLeft: 100,
      scrollTop: 40,
      pointerX: 50,
      pointerY: 60,
    });
    expect(out).toEqual({ scrollLeft: 250, scrollTop: 140 });
    const back = anchoredScroll({ oldZoom: 2, newZoom: 1, ...out, pointerX: 50, pointerY: 60 });
    expect(back).toEqual({ scrollLeft: 100, scrollTop: 40 });
  });

  it("never returns a negative scroll position", () => {
    const out = anchoredScroll({
      oldZoom: 1,
      newZoom: 0.5,
      scrollLeft: 0,
      scrollTop: 0,
      pointerX: 300,
      pointerY: 300,
    });
    expect(out).toEqual({ scrollLeft: 0, scrollTop: 0 });
  });
});

describe("zoom slider", () => {
  it("maps 10% / 100% / 400% to the left end / middle / right end", () => {
    expect(zoomToSlider(0.1)).toBe(0);
    expect(zoomToSlider(1)).toBe(0.5);
    expect(zoomToSlider(4)).toBe(1);
    expect(zoomToSlider(1.5)).toBeCloseTo(0.5833, 3);
  });

  it("round-trips and snaps near the middle", () => {
    expect(sliderToZoom(zoomToSlider(2.5))).toBe(2.5);
    expect(sliderToZoom(zoomToSlider(0.55))).toBe(0.55);
    expect(sliderToZoom(0.51)).toBe(1);
    expect(sliderToZoom(-1)).toBe(0.1);
    expect(sliderToZoom(Number.NaN)).toBe(1);
  });

  it("reports integer percentages", () => {
    expect(zoomPercent(1.5)).toBe(150);
    expect(zoomPercent(0.67)).toBe(67);
  });
});
