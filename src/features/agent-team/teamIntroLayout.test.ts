// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  captureAccountScopeToken,
  installAccountScopeToken,
  type AccountScopeToken,
} from "../../platform/accountScope";
import {
  INTRO_MIN_GAP,
  hasSeenTeamIntro,
  introGrid,
  introLens,
  markTeamIntroSeen,
  popDelay,
  springIn,
} from "./teamIntroLayout";

function account(user: string, generation: number): AccountScopeToken {
  return {
    authTenantId: "company",
    principalKey: user,
    storageTenantKey: "company",
    storageUserKey: user,
    generation,
  };
}

describe("团队页开场标记", () => {
  it("按账号记：A 看过不影响 B，换回 A 仍记得", () => {
    const previous = captureAccountScopeToken();
    try {
      installAccountScopeToken(account("intro_user_a", 101));
      markTeamIntroSeen();
      expect(hasSeenTeamIntro()).toBe(true);
      installAccountScopeToken(account("intro_user_b", 102));
      expect(hasSeenTeamIntro()).toBe(false);
      installAccountScopeToken(account("intro_user_a", 103));
      expect(hasSeenTeamIntro()).toBe(true);
    } finally {
      if (previous) installAccountScopeToken(previous);
    }
  });
});

const reach = (cells: { x: number; y: number }[]) => ({
  x: Math.max(...cells.map((cell) => Math.abs(cell.x))),
  y: Math.max(...cells.map((cell) => Math.abs(cell.y))),
});

describe("teamIntroLayout", () => {
  it("蜂窝铺满画面：以中心为原点，四边都铺到画面外", () => {
    const { cells } = introGrid(1100, 600);
    expect(cells.length).toBeGreaterThanOrEqual(60);
    expect(cells.some((cell) => cell.x === 0 && cell.y === 0 && cell.ring === 0)).toBe(true);
    expect(reach(cells).x).toBeGreaterThanOrEqual(550 - INTRO_MIN_GAP);
    expect(reach(cells).y).toBeGreaterThanOrEqual(300 - INTRO_MIN_GAP);
    expect(new Set(cells.map((cell) => `${cell.x}:${cell.y}`)).size).toBe(cells.length);
  });

  it("大屏放大格距和角色，格子数封顶；没量出尺寸时也能排", () => {
    const small = introGrid(1100, 600);
    const large = introGrid(2560, 1400);
    expect(large.gap).toBeGreaterThan(small.gap);
    expect(large.faceSize).toBeGreaterThan(small.faceSize);
    expect(large.cells.length).toBeLessThanOrEqual(260);
    expect(reach(large.cells).x).toBeGreaterThanOrEqual(1280 - large.gap);
    expect(introGrid(0, 0).cells.length).toBeGreaterThan(0);
  });

  it("鱼眼：中间原大不动，靠边缩小并收进画面里", () => {
    expect(introLens(90, 0, 1000, 600)).toEqual({ x: 90, y: 0, scale: 1 });
    const edge = introLens(700, 0, 1000, 600);
    expect(edge.scale).toBeLessThan(1);
    expect(edge.x).toBeLessThan(500);
    expect(introLens(-700, 0, 1000, 600).x).toBeCloseTo(-edge.x);
  });

  it("从中心一圈圈弹出，大小屏弹完的时间一样；弹出曲线 0 起、1 止", () => {
    for (const grid of [introGrid(1100, 600), introGrid(2560, 1400)]) {
      const center = grid.cells.find((cell) => cell.ring === 0)!;
      const outer = grid.cells.find((cell) => cell.ring === grid.maxRing)!;
      expect(popDelay(center, grid)).toBeLessThan(popDelay(outer, grid));
      expect(popDelay(outer, grid)).toBeLessThanOrEqual(700);
    }
    expect(springIn(0)).toBe(0);
    expect(springIn(1)).toBe(1);
    expect(springIn(0.4)).toBeGreaterThan(0.5);
  });
});
