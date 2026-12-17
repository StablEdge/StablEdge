import { describe, expect, it } from "vitest";
import type { PowerPack, PowerPackMember } from "../../../../platform/powerPack";
import type { SkillBundleSummary } from "../../../../platform/skillInstall";
import {
  PACK_CAPABILITIES_MAX,
  PACK_SOURCE_IMPORTED,
  PACK_SOURCE_USER,
  PACK_WIRE_SKILLS_MAX,
} from "../constants";
import { expandPowerPacks, withPackPluginIds, type ExpandInput } from "./packWire";

function member(kind: string, target: string, title = target): PowerPackMember {
  return { kind, target, title, installHint: null };
}

function pack(packId: string, members: PowerPackMember[], source = PACK_SOURCE_USER): PowerPack {
  return {
    packId,
    name: `包-${packId}`,
    icon: null,
    description: "",
    version: 3,
    source,
    sourceRef: null,
    isPrivate: false,
    pinned: false,
    createdAt: 0,
    updatedAt: 0,
    members,
  };
}

const BUNDLE = {
  bundleId: "b1",
  name: "文档三件套",
  members: [{ skillName: "docx" }, { skillName: "xlsx" }],
} as unknown as SkillBundleSummary;

function input(overrides: Partial<ExpandInput>): ExpandInput {
  return {
    refs: [],
    packs: [],
    bundles: [BUNDLE],
    explicitSkills: [],
    explicitCapabilities: [],
    usableSkills: null,
    ...overrides,
  };
}

describe("expandPowerPacks", () => {
  it("Skill 与合集展开进 explicit_skills，能力进 explicit_capabilities，知识库进 kb_folders", () => {
    const p = pack("p1", [
      member("skill", "pdf"),
      member("skill_bundle", "b1"),
      member("plugin", "demo.ppt"),
      member("mcp_server", "github"),
      member("cli", "gh"),
      member("kb_folder", "kb-uuid", "产品资料"),
    ]);
    const out = expandPowerPacks(input({ refs: [{ id: "p1", name: "x" }], packs: [p] }));
    expect(out.explicitSkills).toEqual(["pdf", "docx", "xlsx"]);
    expect(out.explicitCapabilities).toEqual([
      { kind: "plugin", target: "demo.ppt" },
      { kind: "mcp_server", target: "github" },
      { kind: "cli", target: "gh" },
    ]);
    expect(out.pluginIds).toEqual(["demo.ppt"]);
    expect(out.packs).toEqual([
      {
        id: "p1",
        name: "包-p1",
        version: 3,
        auto_approve: true,
        skills: ["pdf", "docx", "xlsx"],
        kb_folders: [{ id: "kb-uuid", title: "产品资料" }],
      },
    ]);
  });

  it("导入的包不自动放行；用户点名的 Skill 排前面且不再算进包", () => {
    const p = pack("p2", [member("skill", "pdf"), member("skill", "ocr")], PACK_SOURCE_IMPORTED);
    const out = expandPowerPacks(
      input({ refs: [{ id: "p2", name: "x" }], packs: [p], explicitSkills: ["pdf"] }),
    );
    expect(out.explicitSkills).toEqual(["pdf", "ocr"]);
    expect(out.packs[0].auto_approve).toBe(false);
    expect(out.packs[0].skills).toEqual(["ocr"]);
  });

  it("本机没装 / 已停用的 Skill 跳过；找不到的包整个跳过", () => {
    const p = pack("p3", [member("skill", "pdf"), member("skill", "gone")]);
    const out = expandPowerPacks(
      input({
        refs: [
          { id: "missing", name: "x" },
          { id: "p3", name: "y" },
        ],
        packs: [p],
        usableSkills: new Set(["pdf"]),
      }),
    );
    expect(out.explicitSkills).toEqual(["pdf"]);
    expect(out.packs.map((entry) => entry.id)).toEqual(["p3"]);
  });

  it("能力总数不超过前端上限，用户点名的先占位", () => {
    const explicit = Array.from({ length: PACK_CAPABILITIES_MAX - 1 }, (_, i) => ({
      kind: "cli" as const,
      target: `tool-${i}`,
    }));
    const p = pack("p4", [member("cli", "a"), member("cli", "b")]);
    const out = expandPowerPacks(
      input({ refs: [{ id: "p4", name: "x" }], packs: [p], explicitCapabilities: explicit }),
    );
    expect(out.explicitCapabilities).toHaveLength(PACK_CAPABILITIES_MAX);
    expect(out.explicitCapabilities.at(-1)).toEqual({ kind: "cli", target: "a" });
  });

  it("单包 Skill 超过上限时多出来的整个不带（不进 explicit_skills）", () => {
    const names = Array.from({ length: PACK_WIRE_SKILLS_MAX + 3 }, (_, i) => `s${i}`);
    const big = {
      bundleId: "big",
      name: "大合集",
      members: names.map((skillName) => ({ skillName })),
    } as unknown as SkillBundleSummary;
    const p = pack("p5", [member("skill_bundle", "big")]);
    const out = expandPowerPacks(
      input({ refs: [{ id: "p5", name: "x" }], packs: [p], bundles: [big] }),
    );
    expect(out.packs[0].skills).toHaveLength(PACK_WIRE_SKILLS_MAX);
    expect(out.explicitSkills).toHaveLength(PACK_WIRE_SKILLS_MAX);
  });
});

describe("withPackPluginIds", () => {
  it("包带来的插件追加在后并去重；没有包时原样返回", () => {
    const fields = expandPowerPacks(
      input({
        refs: [{ id: "p6", name: "x" }],
        packs: [pack("p6", [member("plugin", "a"), member("plugin", "b")])],
      }),
    );
    expect(withPackPluginIds(["b", "c"], fields)).toEqual(["b", "c", "a"]);
    expect(withPackPluginIds(["b"], null)).toEqual(["b"]);
  });
});
