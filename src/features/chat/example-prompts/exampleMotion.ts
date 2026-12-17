/**
 * 示例卡动画的纯计算：贝塞尔缓动、弹簧、错开时间；外加一个按帧推进的时间轴。
 */
import { LOW_GRAPHICS_ATTR } from "../../../shared/theme/constants";
import { prefersReducedMotion } from "../../../shared/ui/motion/prefersReducedMotion";
import {
  MS_PER_SECOND,
  RISE_DISTANCE_PX,
  RISE_DURATION_MS,
  RISE_KEYFRAME_STEPS,
  RISE_SPRING_DAMPING,
  RISE_SPRING_RESPONSE_S,
  RISE_STAGGER_MAX_STEPS,
  RISE_STAGGER_MS,
  RISE_START_DELAY_MS,
  type BezierPoints,
} from "./motionConstants";

const NEWTON_ITERATIONS = 8;
const NEWTON_EPSILON = 1e-6;
const BISECTION_ITERATIONS = 24;

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** CSS cubic-bezier 的 JS 版：给定进度 x 求 y。先牛顿迭代，不收敛再二分。 */
export function cubicBezier([x1, y1, x2, y2]: BezierPoints): (x: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const solveT = (x: number) => {
    let t = x;
    for (let i = 0; i < NEWTON_ITERATIONS; i += 1) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < NEWTON_EPSILON) return t;
      const d = slopeX(t);
      if (Math.abs(d) < NEWTON_EPSILON) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
      if (sampleX(t) < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (x) => {
    const p = clamp01(x);
    if (p === 0 || p === 1) return p;
    return sampleY(solveT(p));
  };
}

/**
 * 欠阻尼弹簧从 0 走向 1 的位移（质量 1）。response 是无阻尼周期（秒），
 * dampingFraction < 1 时末段有轻微回弹。
 */
export function springAt(
  tSeconds: number,
  response = RISE_SPRING_RESPONSE_S,
  dampingFraction = RISE_SPRING_DAMPING,
): number {
  if (tSeconds <= 0) return 0;
  const omega = (2 * Math.PI) / response;
  const omegaD = omega * Math.sqrt(1 - dampingFraction * dampingFraction);
  const decay = Math.exp(-dampingFraction * omega * tSeconds);
  const sin = ((dampingFraction * omega) / omegaD) * Math.sin(omegaD * tSeconds);
  return 1 - decay * (Math.cos(omegaD * tSeconds) + sin);
}

/** 卡片从下沉 RISE_DISTANCE_PX 升到原位的关键帧（按弹簧采样，最后一帧强制归位）。 */
export function riseKeyframes(distance = RISE_DISTANCE_PX): Keyframe[] {
  const frames: Keyframe[] = [];
  for (let i = 0; i <= RISE_KEYFRAME_STEPS; i += 1) {
    const k = i / RISE_KEYFRAME_STEPS;
    const pos = i === RISE_KEYFRAME_STEPS ? 1 : springAt((k * RISE_DURATION_MS) / MS_PER_SECOND);
    frames.push({ offset: k, transform: `translateY(${(distance * (1 - pos)).toFixed(2)}px)` });
  }
  return frames;
}

/** 第 index 张（阅读顺序）的起步延迟。 */
export function riseDelay(index: number): number {
  return RISE_START_DELAY_MS + Math.min(index, RISE_STAGGER_MAX_STEPS) * RISE_STAGGER_MS;
}

/** 该停动效（系统要求减少动态且没选「始终开启」），或开了低图形模式。 */
export function reduceExampleMotion(): boolean {
  const reduced = prefersReducedMotion();
  const lowGraphics =
    typeof document !== "undefined" && document.documentElement.hasAttribute(LOW_GRAPHICS_ATTR);
  return reduced || lowGraphics;
}

/** jsdom 和老环境没有 Web Animations：调用方据此直接跳到终态。 */
export function canAnimate(el: Element | null): el is HTMLElement {
  return !!el && typeof (el as HTMLElement).animate === "function";
}

export interface Timeline {
  cancel: () => void;
}

/**
 * 按帧推进 0 → 1 的进度，结束时调 done。没有 requestAnimationFrame 时立即跳到终点。
 */
export function runTimeline(
  durationMs: number,
  frame: (progress: number) => void,
  done: () => void,
): Timeline {
  if (typeof requestAnimationFrame !== "function" || durationMs <= 0) {
    frame(1);
    done();
    return { cancel: () => undefined };
  }
  let raf = 0;
  let cancelled = false;
  const start = performance.now();
  const tick = (now: number) => {
    if (cancelled) return;
    const p = clamp01((now - start) / durationMs);
    frame(p);
    if (p < 1) raf = requestAnimationFrame(tick);
    else done();
  };
  raf = requestAnimationFrame(tick);
  return {
    cancel: () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    },
  };
}
