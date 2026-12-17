/** 来源查表（0.4.7 P1）：内置来源、规格表外部平台、不认识的来源三种口径。 */
import { describe, expect, it } from "vitest";
import {
  BUILTIN_INTAKE_SOURCES,
  BUILTIN_ISSUE_SOURCES,
  PLATFORM_SPECS,
} from "../../generated/platformSpec";
import { issueRecord } from "./issueTestFixtures";
import { SOURCE_TAG_KEYS, SOURCE_TAG_OF } from "./list/filterConstants";
import { issueRow } from "./list/groupRows";
import { sourceTagOf } from "./list/issueFilter";
import { sourceLabelKey } from "./list/sourceLabel";
import {
  isBuiltinSource,
  isExternalPlatformSource,
  isKnownSource,
  platformSpecOf,
  sourceI18nId,
  UNKNOWN_SOURCE_I18N_ID,
} from "./platformSource";

describe("platformSource", () => {
  it("规格表的 id 不重复，外部平台都不是内置来源", () => {
    const ids = PLATFORM_SPECS.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of PLATFORM_SPECS) {
      expect(isBuiltinSource(row.id)).toBe(!row.external);
      expect(isExternalPlatformSource(row.id)).toBe(row.external);
      expect(isKnownSource(row.id)).toBe(true);
    }
  });

  it("待接入来源是任务来源的子集，内置来源都在筛选归类表里", () => {
    for (const source of BUILTIN_INTAKE_SOURCES) {
      expect(BUILTIN_ISSUE_SOURCES).toContain(source);
    }
    for (const source of BUILTIN_ISSUE_SOURCES) {
      expect(isBuiltinSource(source)).toBe(true);
      expect(Object.keys(SOURCE_TAG_OF)).toContain(source);
    }
  });

  it("查得到规格行：外部平台和接外部平台的内置来源有行，自家来源没有", () => {
    expect(platformSpecOf("gitlab_issue")?.external).toBe(true);
    expect(platformSpecOf("github")?.external).toBe(false);
    expect(platformSpecOf("agent")).toBeNull();
    expect(platformSpecOf("not_a_platform")).toBeNull();
  });

  it("来源名 i18n 尾段：认识的原样，不认识的归外部平台", () => {
    expect(sourceI18nId("github")).toBe("github");
    expect(sourceI18nId("colleague")).toBe("colleague");
    expect(sourceI18nId("linear_issue")).toBe("linear_issue");
    expect(sourceI18nId("not_a_platform")).toBe(UNKNOWN_SOURCE_I18N_ID);
    expect(sourceI18nId("stabledge")).toBe(UNKNOWN_SOURCE_I18N_ID);
  });

  it("归在外部平台的任务，标签写平台自己的名字；内置来源仍写类别", () => {
    const gitlab = issueRow(issueRecord({ source: "gitlab_issue" }));
    expect(sourceLabelKey(gitlab, "external")).toBe("issues.intake.source.gitlab_issue");
    const github = issueRow(issueRecord({ source: "github" }));
    const tag = sourceTagOf("github");
    expect(tag).toBe("github");
    if (tag) expect(sourceLabelKey(github, tag)).toBe("issues.list.source.github");
  });

  it("待我审查的 MR：变更请求种类，只回写评论，标签写平台自己的名字", () => {
    const row = platformSpecOf("gitlab_mr");
    expect(row?.external).toBe(true);
    expect(row?.objectKind).toBe("change_request");
    expect(row?.binding.targetKind).toBe("me");
    expect(row?.writeback).toEqual({
      comment: true,
      complete: false,
      reopen: false,
      transition: false,
      decide: false,
    });
    expect(row?.origin).toEqual({ platform: "gitlab", kind: "merge_request" });
    expect(sourceI18nId("gitlab_mr")).toBe("gitlab_mr");
    const mr = issueRow(issueRecord({ source: "gitlab_mr" }));
    expect(sourceLabelKey(mr, "external")).toBe("issues.intake.source.gitlab_mr");
  });

  it("兜底尾段就是筛选里的外部平台类别", () => {
    expect(SOURCE_TAG_KEYS).toContain(UNKNOWN_SOURCE_I18N_ID);
  });
});
