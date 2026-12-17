// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  captureAccountScopeToken,
  installAccountScopeToken,
  type AccountScopeToken,
} from "../../platform/accountScope";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { STORAGE_KEY } from "../../platform/storage";
import {
  PAGE_INTRO_KIND,
  hasSeenPageIntro,
  introKindForTab,
  markPageIntroSeen,
} from "./pageIntroSeen";

function account(user: string, generation: number): AccountScopeToken {
  return {
    authTenantId: "company",
    principalKey: user,
    storageTenantKey: "company",
    storageUserKey: user,
    generation,
  };
}

beforeEach(() => {
  globalThis.localStorage.clear();
});

describe("一级页开场的看过记录", () => {
  it("四个页面各对应一段开场，团队页和其它页没有", () => {
    expect(introKindForTab("remote-control")).toBe(PAGE_INTRO_KIND.REMOTE);
    expect(introKindForTab("skills")).toBe(PAGE_INTRO_KIND.ABILITY);
    expect(introKindForTab("task")).toBe(PAGE_INTRO_KIND.AUTOMATION);
    expect(introKindForTab("issues")).toBe(PAGE_INTRO_KIND.ISSUES);
    expect(introKindForTab("team")).toBeNull();
    expect(introKindForTab("kb")).toBeNull();
    expect(introKindForTab("settings")).toBeNull();
  });

  it("没看过时为 false；记下后只影响这一页，写的是约定的键", () => {
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.ABILITY)).toBe(false);
    markPageIntroSeen(PAGE_INTRO_KIND.ABILITY);
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.ABILITY)).toBe(true);
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.REMOTE)).toBe(false);
    expect(scopedLocalStorage.getItem(STORAGE_KEY.SE_ABILITY_INTRO_SEEN_V1)).toBe("1");
    expect(STORAGE_KEY.SE_REMOTE_INTRO_SEEN_V1).toBe("se_remote_intro_seen_v1");
    expect(STORAGE_KEY.SE_AUTOMATION_INTRO_SEEN_V1).toBe("se_automation_intro_seen_v1");
    expect(STORAGE_KEY.SE_ISSUES_INTRO_SEEN_V1).toBe("se_issues_intro_seen_v1");
  });

  it("按账号记：A 看过不影响 B，换回 A 仍记得", () => {
    const previous = captureAccountScopeToken();
    try {
      installAccountScopeToken(account("page_intro_a", 201));
      markPageIntroSeen(PAGE_INTRO_KIND.ISSUES);
      expect(hasSeenPageIntro(PAGE_INTRO_KIND.ISSUES)).toBe(true);
      installAccountScopeToken(account("page_intro_b", 202));
      expect(hasSeenPageIntro(PAGE_INTRO_KIND.ISSUES)).toBe(false);
      installAccountScopeToken(account("page_intro_a", 203));
      expect(hasSeenPageIntro(PAGE_INTRO_KIND.ISSUES)).toBe(true);
    } finally {
      if (previous) installAccountScopeToken(previous);
    }
  });
});
