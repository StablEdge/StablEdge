import { describe, expect, it } from "vitest";

import { fixtureCompany } from "../test/authFixtures";
import { selfDisplayName, sessionProfile } from "./authSelfNames";

describe("authSelfNames (Q-315)", () => {
  it("builds the profile from the real name and the active company's nickname", () => {
    const company = { ...fixtureCompany, nickname: "小张" };
    expect(sessionProfile("张三", company)).toEqual({
      realName: "张三",
      nickname: "小张",
      avatarUrl: "",
    });
    expect(sessionProfile(undefined, null)).toEqual({ realName: "", nickname: "", avatarUrl: "" });
  });

  it("shows real name, then nickname, then username", () => {
    const profile = { realName: " 张三 ", nickname: "小张", avatarUrl: "" };
    expect(selfDisplayName(profile, "zhangsan")).toBe("张三");
    expect(selfDisplayName({ ...profile, realName: "" }, "zhangsan")).toBe("小张");
    expect(selfDisplayName({ ...profile, realName: "", nickname: "" }, "zhangsan")).toBe(
      "zhangsan",
    );
    expect(selfDisplayName({ ...profile, realName: "", nickname: "" }, null)).toBe("");
  });
});
