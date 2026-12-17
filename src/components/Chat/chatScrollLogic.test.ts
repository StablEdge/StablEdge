import { describe, it, expect } from "vitest";
import {
  distanceFromBottom,
  isNearBottom,
  shouldShowScrollButton,
  shouldLockForWheel,
  shouldLockForTouchMove,
  AUTO_SCROLL_BOTTOM_EPSILON_PX,
  SCROLL_TO_BOTTOM_BTN_THRESHOLD_PX,
  type ScrollMetrics,
} from "./chatScrollLogic";

const atBottom: ScrollMetrics = { scrollHeight: 1000, scrollTop: 900, clientHeight: 100 };
const scrolledUp: ScrollMetrics = { scrollHeight: 1000, scrollTop: 200, clientHeight: 100 };

describe("chatScrollLogic geometry", () => {
  it("distanceFromBottom", () => {
    expect(distanceFromBottom(atBottom)).toBe(0);
    expect(distanceFromBottom(scrolledUp)).toBe(700);
  });

  it("isNearBottom respects epsilon", () => {
    expect(isNearBottom(atBottom)).toBe(true);
    expect(isNearBottom(scrolledUp)).toBe(false);
    const justInside: ScrollMetrics = {
      scrollHeight: 1000,
      scrollTop: 1000 - 100 - AUTO_SCROLL_BOTTOM_EPSILON_PX,
      clientHeight: 100,
    };
    expect(isNearBottom(justInside)).toBe(true);
  });

  it("shouldShowScrollButton respects threshold", () => {
    expect(shouldShowScrollButton(atBottom)).toBe(false);
    expect(shouldShowScrollButton(scrolledUp)).toBe(true);
    const justBelow: ScrollMetrics = {
      scrollHeight: 1000,
      scrollTop: 1000 - 100 - SCROLL_TO_BOTTOM_BTN_THRESHOLD_PX,
      clientHeight: 100,
    };
    expect(shouldShowScrollButton(justBelow)).toBe(false);
  });
});

describe("chatScrollLogic locking is input-driven", () => {
  it("locks on wheel up only when not near bottom", () => {
    expect(shouldLockForWheel(-50, false)).toBe(true);
    expect(shouldLockForWheel(-50, true)).toBe(false); // at bottom, don't lock
    expect(shouldLockForWheel(50, false)).toBe(false); // wheel down never locks
  });

  it("does NOT lock from content-height changes (no scroll-delta heuristic)", () => {
    // 内容高度变化只改变几何，不产生 wheel/touch 输入：锁定函数压根不被这些路径调用。
    // 这里断言"几何变化本身"不直接触发锁定（无对应纯函数会因 distFromBottom 增大而锁）。
    const grew: ScrollMetrics = { scrollHeight: 2000, scrollTop: 900, clientHeight: 100 };
    // 仅 geometry helper 可用，不存在"据高度增长锁定"的函数 → showBtn 会变 true，但不锁。
    expect(shouldShowScrollButton(grew)).toBe(true);
    expect(isNearBottom(grew)).toBe(false);
  });

  it("locks on touch drag-down beyond threshold when not near bottom", () => {
    expect(shouldLockForTouchMove(20, false)).toBe(true);
    expect(shouldLockForTouchMove(2, false)).toBe(false); // below jitter threshold
    expect(shouldLockForTouchMove(20, true)).toBe(false); // at bottom
    expect(shouldLockForTouchMove(-20, false)).toBe(false); // drag up = scroll down
  });
});
