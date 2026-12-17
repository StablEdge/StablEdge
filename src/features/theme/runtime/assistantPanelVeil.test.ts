import { describe, expect, it } from "vitest";
import type { ModeTokens, Region } from "../../../generated/commands";
import {
  ASSISTANT_PANEL_BG_TOKEN,
  hasAssistantPanel,
  literalColorAlpha,
} from "./assistantPanelVeil";
import {
  REGION_VEIL_FLOOR,
  REGION_VEIL_FLOOR_WITH_PANEL,
  normalizeRegion,
  normalizeRegions,
} from "./themeRegions";

const panelTokens = (light?: string, dark?: string): ModeTokens => ({
  light: light === undefined ? {} : { [ASSISTANT_PANEL_BG_TOKEN]: light },
  dark: dark === undefined ? {} : { [ASSISTANT_PANEL_BG_TOKEN]: dark },
});
const LOW_VEIL = 0.1;
const lowVeil = { image: "h", veil: LOW_VEIL } as Region;

describe("AI 回复底板放宽对话区面纱下限", () => {
  it("有底板：明暗都是看得见的直写颜色，对话区下限放宽，其他区块不变", () => {
    for (const [light, dark] of [
      ["#fff", "#1c1c1c"],
      ["rgba(255, 255, 255, 0.8)", "hsla(0, 0%, 10%, 0.9)"],
      ["rgb(255 255 255 / 50%)", "#1c1c1cff"],
    ]) {
      expect(hasAssistantPanel(panelTokens(light, dark))).toBe(true);
    }
    expect(REGION_VEIL_FLOOR_WITH_PANEL.conversation).toBe(0);
    expect(normalizeRegion("conversation", lowVeil, true).veil).toBe(LOW_VEIL);
    expect(normalizeRegion("conversation", { image: "h", veil: 0 } as Region, true).veil).toBe(0);
    expect(normalizeRegion("file", lowVeil, true).veil).toBe(REGION_VEIL_FLOOR.file);
    // 只放宽下限：没写 veil 时默认值不变。
    expect(normalizeRegion("conversation", { image: "h" } as Region, true).veil).toBe(
      REGION_VEIL_FLOOR.conversation,
    );
    expect(normalizeRegions({ conversation: lowVeil }, true)[0].veil).toBe(LOW_VEIL);
  });

  it("没底板：没写、只写一套、引用或混色，下限仍是原值", () => {
    for (const tokens of [
      null,
      undefined,
      panelTokens(),
      panelTokens("#fff"),
      panelTokens(undefined, "#fff"),
      panelTokens("var(--surface)", "#000"),
      panelTokens("color-mix(in srgb, #fff 80%, transparent)", "#000"),
      { light: undefined, dark: undefined } as unknown as ModeTokens,
    ]) {
      expect(hasAssistantPanel(tokens)).toBe(false);
    }
    expect(normalizeRegion("conversation", lowVeil, false).veil).toBe(
      REGION_VEIL_FLOOR.conversation,
    );
    expect(normalizeRegion("conversation", lowVeil).veil).toBe(REGION_VEIL_FLOOR.conversation);
  });

  it("底板是 transparent 或不透明度为 0：按没设处理", () => {
    for (const clear of [
      "transparent",
      "TRANSPARENT",
      "#ffffff00",
      "rgba(255, 255, 255, 0)",
      "hsla(0, 0%, 0%, 0)",
      "rgb(0 0 0 / 0%)",
    ]) {
      expect(literalColorAlpha(clear)).toBe(0);
      expect(hasAssistantPanel(panelTokens(clear, clear))).toBe(false);
      expect(hasAssistantPanel(panelTokens("#fff", clear))).toBe(false);
    }
  });
});
