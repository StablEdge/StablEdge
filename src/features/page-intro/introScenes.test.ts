// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import zhPages from "../../i18n/locales/zh-CN/pages.json";
import enPages from "../../i18n/locales/en-US/pages.json";
import zhKb from "../../i18n/locales/zh-CN/kb.json";
import enKb from "../../i18n/locales/en-US/kb.json";
import { buildIntroSetup } from "./introScenes";
import { PAGE_INTRO_KIND } from "./pageIntroSeen";
import {
  ABILITY_CATEGORY,
  ABILITY_INTRO_SHOW_CLI,
  abilityCategories,
  abilityWheel,
} from "./scenes/abilityScene";

function recordingT(): { t: TFunction; keys: Set<string> } {
  const keys = new Set<string>();
  const t = ((key: string) => {
    keys.add(key);
    return key;
  }) as unknown as TFunction;
  return { t, keys };
}

const has = (pages: Record<string, string>, kb: Record<string, string>, key: string) =>
  key.startsWith("kb:") ? key.slice(3) in kb : key in pages;

describe("能力页开场的命令行工具开关", () => {
  it("默认关闭（mcpcli 还没并进 preview）", () => {
    expect(ABILITY_INTRO_SHOW_CLI).toBe(false);
  });

  it("关时拨轮和分类里都没有命令行工具", () => {
    expect(abilityWheel(false).some((it) => it.cat === ABILITY_CATEGORY.CLI)).toBe(false);
    expect(abilityCategories(false)).not.toContain(ABILITY_CATEGORY.CLI);
    const { t, keys } = recordingT();
    const setup = buildIntroSetup(PAGE_INTRO_KIND.ABILITY, t, false);
    expect(keys.has("pageIntro.ability.cat.cli")).toBe(false);
    expect(setup.copy.subtitle).toBe("pageIntro.ability.subtitle");
  });

  it("开时四类交替出现，命令行工具排在最后一类", () => {
    const wheel = abilityWheel(true);
    expect(wheel.some((it) => it.cat === ABILITY_CATEGORY.CLI)).toBe(true);
    expect(abilityCategories(true)).toEqual(["skill", "mcp", "plugin", "cli"]);
    const { t, keys } = recordingT();
    const setup = buildIntroSetup(PAGE_INTRO_KIND.ABILITY, t, true);
    expect(keys.has("pageIntro.ability.cat.cli")).toBe(true);
    expect(setup.copy.subtitle).toBe("pageIntro.ability.subtitleWithCli");
  });
});

describe("开场文案键", () => {
  it("四段开场用到的键在 zh-CN 和 en-US 里都存在", () => {
    const { t, keys } = recordingT();
    for (const kind of Object.values(PAGE_INTRO_KIND)) buildIntroSetup(kind, t, true);
    keys.add("pageIntro.skip");
    const missing = [...keys].filter(
      (key) =>
        !has(zhPages as Record<string, string>, zhKb as Record<string, string>, key) ||
        !has(enPages as Record<string, string>, enKb as Record<string, string>, key),
    );
    expect(missing).toEqual([]);
  });
});
