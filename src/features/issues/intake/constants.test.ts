import { describe, expect, it } from "vitest";
import { FEISHU_TEAM_ONLY, TEAM_ONLY_SOURCES } from "./constants";

describe("Q160 飞书放开给所有版本（11-04 拍板）", () => {
  it("与宿主 FEISHU_TEAM_ONLY 同值", () => {
    expect(FEISHU_TEAM_ONLY).toBe(false);
  });

  it("团队版专属来源由常量推导：飞书与 GitHub 不在其中，团队指派、飞书项目、同事转发仍在", () => {
    expect(TEAM_ONLY_SOURCES).toEqual(["team", "feishu_project", "colleague"]);
    expect(TEAM_ONLY_SOURCES).not.toContain("feishu");
    expect(TEAM_ONLY_SOURCES).not.toContain("github");
  });
});
