import { describe, expect, it } from "vitest";
import { isReturningUser, needsVersionForReturningCheck, shouldActivateUsageIntro } from "./gate";

const base = {
  prefsLoaded: true,
  setupCompleted: true,
  introCompleted: false,
  skippedByEnv: false,
  alreadyActivated: false,
};

describe("shouldActivateUsageIntro", () => {
  it("满足全部条件时激活", () => {
    expect(shouldActivateUsageIntro(base)).toBe(true);
  });

  it("prefs 未 load 时不激活", () => {
    expect(shouldActivateUsageIntro({ ...base, prefsLoaded: false })).toBe(false);
  });

  it("setup 未完成时不激活", () => {
    expect(shouldActivateUsageIntro({ ...base, setupCompleted: false })).toBe(false);
  });

  it("已完成导览时不激活", () => {
    expect(shouldActivateUsageIntro({ ...base, introCompleted: true })).toBe(false);
  });

  it("环境跳过时不激活", () => {
    expect(shouldActivateUsageIntro({ ...base, skippedByEnv: true })).toBe(false);
  });

  it("已 activate 过时不重复", () => {
    expect(shouldActivateUsageIntro({ ...base, alreadyActivated: true })).toBe(false);
  });
});

describe("isReturningUser", () => {
  const fresh = { firstInstallVersion: undefined, currentVersion: "0.4.6", localProjectCount: 0 };

  it("本地有项目就是老用户，不管版本", () => {
    expect(isReturningUser({ ...fresh, localProjectCount: 1, currentVersion: null })).toBe(true);
  });

  it("首装版本早于当前版本是老用户；相等或没有记录是新用户", () => {
    expect(isReturningUser({ ...fresh, firstInstallVersion: "0.4.5" })).toBe(true);
    expect(isReturningUser({ ...fresh, firstInstallVersion: "0.4.6" })).toBe(false);
    expect(isReturningUser(fresh)).toBe(false);
  });

  it("版本取不到时只看项目", () => {
    expect(isReturningUser({ ...fresh, firstInstallVersion: "0.4.5", currentVersion: null })).toBe(
      false,
    );
  });

  it("只有「有首装记录、没有项目」时才需要去取版本", () => {
    expect(needsVersionForReturningCheck("0.4.5", 0)).toBe(true);
    expect(needsVersionForReturningCheck(undefined, 0)).toBe(false);
    expect(needsVersionForReturningCheck("0.4.5", 3)).toBe(false);
  });
});
