import { describe, expect, it } from "vitest";
import { cubicBezier, riseDelay, riseKeyframes, springAt } from "./exampleMotion";
import {
  EASE_EMPHASIZED_DECELERATE,
  EASE_STANDARD,
  RISE_DISTANCE_PX,
  RISE_STAGGER_MAX_STEPS,
  RISE_STAGGER_MS,
  RISE_START_DELAY_MS,
} from "./motionConstants";

const PRECISION = 3;

describe("cubicBezier", () => {
  it("两端固定在 0 和 1，中间单调", () => {
    const ease = cubicBezier(EASE_STANDARD);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    let last = 0;
    for (let i = 1; i < 10; i += 1) {
      const v = ease(i / 10);
      expect(v).toBeGreaterThan(last);
      last = v;
    }
  });

  it("减速曲线前段走得快", () => {
    expect(cubicBezier(EASE_EMPHASIZED_DECELERATE)(0.25)).toBeGreaterThan(0.6);
  });

  it("线性控制点得到线性结果", () => {
    expect(cubicBezier([0, 0, 1, 1])(0.3)).toBeCloseTo(0.3, PRECISION);
  });
});

describe("上升弹簧", () => {
  it("从 0 出发，最后停在 1 附近，过冲很小", () => {
    expect(springAt(0)).toBe(0);
    expect(springAt(2)).toBeCloseTo(1, PRECISION);
    const peak = Math.max(...Array.from({ length: 100 }, (_, i) => springAt(i / 100)));
    expect(peak).toBeLessThan(1.02);
  });

  it("关键帧从下沉位置开始，最后一帧归位", () => {
    const frames = riseKeyframes();
    expect(frames[0]?.transform).toBe(`translateY(${RISE_DISTANCE_PX.toFixed(2)}px)`);
    expect(frames.at(-1)?.transform).toBe("translateY(0.00px)");
    expect(frames.at(-1)?.offset).toBe(1);
  });

  it("错开延迟到第 12 张封顶", () => {
    expect(riseDelay(0)).toBe(RISE_START_DELAY_MS);
    expect(riseDelay(1)).toBe(RISE_START_DELAY_MS + RISE_STAGGER_MS);
    expect(riseDelay(RISE_STAGGER_MAX_STEPS + 5)).toBe(riseDelay(RISE_STAGGER_MAX_STEPS));
  });
});
