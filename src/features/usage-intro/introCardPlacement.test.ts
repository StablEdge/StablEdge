import { describe, expect, it } from "vitest";
import { INTRO_CARD_GAP_PX, INTRO_VIEWPORT_MARGIN_PX, placeIntroCard } from "./introCardPlacement";

const viewport = { width: 1200, height: 800 };
const card = { width: 300, height: 200 };

describe("placeIntroCard", () => {
  it("没有高亮区时居中", () => {
    expect(placeIntroCard(null, card, viewport)).toEqual({ top: 300, left: 450 });
  });

  it("优先放在高亮区右侧，纵向对齐高亮区中线", () => {
    const target = { top: 300, left: 0, width: 56, height: 40 };
    expect(placeIntroCard(target, card, viewport)).toEqual({
      top: 220,
      left: 56 + INTRO_CARD_GAP_PX,
    });
  });

  it("右侧放不下时放左侧", () => {
    const target = { top: 300, left: 900, width: 300, height: 200 };
    expect(placeIntroCard(target, card, viewport)).toEqual({
      top: 300,
      left: 900 - INTRO_CARD_GAP_PX - card.width,
    });
  });

  it("左右都放不下时放下方", () => {
    const target = { top: 40, left: 200, width: 800, height: 300 };
    expect(placeIntroCard(target, card, viewport)).toEqual({
      top: 340 + INTRO_CARD_GAP_PX,
      left: 450,
    });
  });

  it("高亮区几乎占满窗口时居中", () => {
    const target = { top: 0, left: 0, width: 1200, height: 800 };
    expect(placeIntroCard(target, card, viewport)).toEqual({ top: 300, left: 450 });
  });

  it("贴底的高亮区不会把卡片推出视口", () => {
    const target = { top: 760, left: 0, width: 56, height: 40 };
    const { top } = placeIntroCard(target, card, viewport);
    expect(top).toBe(viewport.height - card.height - INTRO_VIEWPORT_MARGIN_PX);
  });
});
