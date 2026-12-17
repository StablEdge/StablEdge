// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { META_EXPLICIT_CAPABILITIES } from "../../../features/chat/capability-mention/ref/constants";
import * as barrel from "./index";
import * as hydrate from "./hydrateEditable";
import {
  META_EXPLICIT_SKILLS,
  META_MENTION_USERS,
  chipHintsFromMetadata,
  chipHintsFromUnknown,
  compactChipHints,
  withCapabilities,
  withPluginChips,
} from "./chipHints";

describe("chipHints（从 hydrateEditable 下沉的叶子模块）", () => {
  it("原路径 hydrateEditable 与 chatInput 桶拿到的是同一批导出", () => {
    for (const mod of [hydrate, barrel]) {
      expect(mod.chipHintsFromMetadata).toBe(chipHintsFromMetadata);
      expect(mod.chipHintsFromUnknown).toBe(chipHintsFromUnknown);
      expect(mod.compactChipHints).toBe(compactChipHints);
      expect(mod.META_EXPLICIT_SKILLS).toBe(META_EXPLICIT_SKILLS);
      expect(mod.META_MENTION_USERS).toBe(META_MENTION_USERS);
    }
    expect(META_EXPLICIT_SKILLS).toBe("explicitSkills");
    expect(META_MENTION_USERS).toBe("mentionUsers");
  });

  it("metadata → hints：只收非空字符串，能力引用只在非空时带上", () => {
    expect(chipHintsFromMetadata(undefined)).toEqual({ skills: [], mentions: [] });
    expect(
      chipHintsFromMetadata({ explicitSkills: ["pdf", 3, ""], mentionUsers: "alice" }),
    ).toEqual({ skills: ["pdf"], mentions: [] });
    expect(
      chipHintsFromMetadata({
        [META_EXPLICIT_CAPABILITIES]: [{ kind: "plugin", target: "demo.ppt" }],
      }).capabilities,
    ).toEqual(["plugin:demo.ppt"]);
  });

  it("草稿 JSON → hints：非对象一律空，字段逐个校验", () => {
    expect(chipHintsFromUnknown(null)).toEqual({});
    expect(chipHintsFromUnknown([1, 2])).toEqual({});
    expect(chipHintsFromUnknown("x")).toEqual({});
    expect(
      chipHintsFromUnknown({ skills: ["a", 1], mentions: ["b"], capabilities: ["cli:gh"] }),
    ).toEqual({ skills: ["a"], mentions: ["b"], capabilities: ["cli:gh"] });
    expect(chipHintsFromUnknown({ pluginChips: "bad" })).toEqual({ skills: [], mentions: [] });
  });

  it("压缩：空列表丢掉，全空返回 undefined，结果是拷贝", () => {
    expect(compactChipHints(undefined)).toBeUndefined();
    expect(compactChipHints({ skills: [], mentions: [], capabilities: [] })).toBeUndefined();
    const skills = ["pdf"];
    const compact = compactChipHints({ skills, mentions: [] });
    expect(compact).toEqual({ skills: ["pdf"] });
    expect(compact?.skills).not.toBe(skills);
  });

  it("withCapabilities / withPluginChips：空列表原样返回同一对象", () => {
    const base = { skills: ["a"] };
    expect(withCapabilities(base, [])).toBe(base);
    expect(withPluginChips(base, [])).toBe(base);
    expect(withCapabilities(base, ["cli:gh"])).toEqual({ skills: ["a"], capabilities: ["cli:gh"] });
  });
});
