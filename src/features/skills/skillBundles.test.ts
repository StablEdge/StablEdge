import { describe, expect, it } from "vitest";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import type { SkillBundleSummary } from "../../platform/skillInstall";
import {
  bundleEnabledState,
  bundleSubtitleKey,
  partitionSkillBundles,
  skillCanJoinBundle,
  skillRemovedWithBundle,
} from "./skillBundles";

const FOREIGN_SOURCES = ["builtin", "plugin", "enterprise_managed", "marketplace", "thirdparty"];

function skill(name: string, uuid?: string, enabled = true): SkillInfo {
  return {
    name,
    uuid,
    description: "",
    version: "1.0.0",
    enabled,
    is_builtin: false,
    source_path: `/skills/${name}`,
    installed_at: 0,
    last_used_at: null,
    use_count: 0,
    source: "upload",
  };
}

function bundle(id: string, members: [string, string][]): SkillBundleSummary {
  return {
    bundleId: id,
    name: id,
    kind: "directory",
    sourceType: "local_directory",
    sourceRef: "",
    installedAt: 0,
    members: members.map(([skillUuid, skillName]) => ({ skillUuid, skillName })),
    enabledCount: members.length,
    memberCount: members.length,
  } as unknown as SkillBundleSummary;
}

describe("partitionSkillBundles", () => {
  it("按 uuid 归入合集，其余保持原顺序作为散装", () => {
    const skills = [skill("pdf", "u-pdf"), skill("docx", "u-docx"), skill("xlsx", "u-xlsx")];
    const result = partitionSkillBundles(skills, [
      bundle("office", [
        ["u-xlsx", "xlsx"],
        ["u-docx", "docx"],
      ]),
    ]);
    expect(result.bundles).toHaveLength(1);
    expect(result.bundles[0].members.map((s) => s.name)).toEqual(["xlsx", "docx"]);
    expect(result.loose.map((s) => s.name)).toEqual(["pdf"]);
  });

  it("没有 uuid 时按名字匹配；一个成员都找不到的合集不显示", () => {
    const skills = [skill("lark-im")];
    const result = partitionSkillBundles(skills, [
      bundle("lark", [["u-missing", "lark-im"]]),
      bundle("ghost", [["u-x", "nope"]]),
    ]);
    expect(result.bundles.map((b) => b.bundle.bundleId)).toEqual(["lark"]);
    expect(result.loose).toEqual([]);
  });

  it("同一个 Skill 只归入先出现的合集", () => {
    const skills = [skill("a", "u-a")];
    const result = partitionSkillBundles(skills, [
      bundle("first", [["u-a", "a"]]),
      bundle("second", [["u-a", "a"]]),
    ]);
    expect(result.bundles.map((b) => b.bundle.bundleId)).toEqual(["first"]);
  });
});

describe("bundleEnabledState", () => {
  it("部分启用与全部启用", () => {
    expect(bundleEnabledState([{ enabled: true }, { enabled: false }])).toEqual({
      enabled: 1,
      total: 2,
      partial: true,
      allEnabled: false,
    });
    expect(bundleEnabledState([{ enabled: true }, { enabled: true }]).allEnabled).toBe(true);
    expect(bundleEnabledState([{ enabled: false }]).partial).toBe(false);
  });

  it("企业下行成员不计入（它的启用归企业安装记录，整组启停不动它）", () => {
    const state = bundleEnabledState([
      { enabled: true, source: "upload" },
      { enabled: false, source: "enterprise_managed" },
    ]);
    expect(state).toEqual({ enabled: 1, total: 1, partial: false, allEnabled: true });
  });
});

describe("归类与删除分开判定", () => {
  it("任何来源都能归进合集，只要有 uuid", () => {
    for (const source of ["upload", "agent", ...FOREIGN_SOURCES]) {
      expect(skillCanJoinBundle({ uuid: `u-${source}` })).toBe(true);
    }
    expect(skillCanJoinBundle({ uuid: undefined })).toBe(false);
  });

  it("整组卸载只删用户自己装的，其他来源只移出", () => {
    expect(skillRemovedWithBundle({ is_builtin: false, source: "upload" })).toBe(true);
    expect(skillRemovedWithBundle({ is_builtin: false, source: "agent" })).toBe(true);
    for (const source of FOREIGN_SOURCES) {
      expect(skillRemovedWithBundle({ is_builtin: false, source })).toBe(false);
    }
    expect(skillRemovedWithBundle({ is_builtin: true, source: "upload" })).toBe(false);
  });
});

describe("bundleSubtitleKey", () => {
  it("未知 kind 退回 directory 文案", () => {
    expect(bundleSubtitleKey("repo")).toBe("bundle.subtitle.repo");
    expect(bundleSubtitleKey("cli")).toBe("bundle.subtitle.cli");
    expect(bundleSubtitleKey("unknown")).toBe("bundle.subtitle.directory");
  });
});
