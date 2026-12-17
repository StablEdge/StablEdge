import { describe, expect, it } from "vitest";
import type { ForgeAccountInfo } from "../../../../generated/commands";
import { intakeView } from "../../../issues/intake/intakeTestFixtures";
import {
  effectiveAccount,
  githubTaskAccounts,
  needsAccountChoice,
  pinnedAccountKey,
  pinnedIn,
  UNPINNED_ACCOUNT_KEY,
  withPinnedAccount,
} from "./githubTaskAccount";
import { draftFromSettings, isDraftDirty, settingsFromDraft } from "./issueIntakeDraft";

function account(overrides: Partial<ForgeAccountInfo>): ForgeAccountInfo {
  return {
    key: "github|github.com|me",
    platform: "github",
    host: "github.com",
    login: "me",
    scopes: null,
    missingScopes: [],
    allowInsecureHttp: false,
    tokenMask: "ghp_…",
    addedAt: "2026-11-01T00:00:00Z",
    ...overrides,
  } as ForgeAccountInfo;
}

const PERSONAL = account({});
const WORK = account({ key: "github|github.com|me-at-work", login: "me-at-work" });
const ENTERPRISE = account({ key: "github|ghe.corp.example|me", host: "ghe.corp.example" });
const GITLAB = account({ key: "gitlab|gitlab.com|me", platform: "gitlab", host: "gitlab.com" });

describe("githubTaskAccount", () => {
  it("keeps only github.com accounts, in registration order", () => {
    const candidates = githubTaskAccounts([GITLAB, WORK, ENTERPRISE, PERSONAL]);
    expect(candidates.map((a) => a.login)).toEqual(["me-at-work", "me"]);
    expect(githubTaskAccounts([account({ host: " GitHub.com " })])).toHaveLength(1);
  });

  it("asks for a choice only when more than one account qualifies", () => {
    expect(needsAccountChoice([])).toBe(false);
    expect(needsAccountChoice([PERSONAL])).toBe(false);
    expect(needsAccountChoice([PERSONAL, WORK])).toBe(true);
  });

  it("shows the pin only while that account still exists", () => {
    expect(pinnedIn([PERSONAL, WORK], WORK.key)).toBe(WORK.key);
    expect(pinnedIn([PERSONAL], WORK.key)).toBe(UNPINNED_ACCOUNT_KEY);
    expect(pinnedIn([PERSONAL, WORK], UNPINNED_ACCOUNT_KEY)).toBe(UNPINNED_ACCOUNT_KEY);
  });

  it("resolves the account the host will use: the pin, else the first registered", () => {
    expect(effectiveAccount([PERSONAL, WORK], WORK.key)).toBe(WORK);
    expect(effectiveAccount([PERSONAL, WORK], UNPINNED_ACCOUNT_KEY)).toBe(PERSONAL);
    expect(effectiveAccount([PERSONAL, WORK], "github|github.com|removed")).toBe(PERSONAL);
    expect(effectiveAccount([], WORK.key)).toBeNull();
  });

  it("writes the pin into settings and drops the field when unpinned", () => {
    const { settings } = intakeView();
    expect(pinnedAccountKey(settings.github)).toBe(UNPINNED_ACCOUNT_KEY);
    const pinned = withPinnedAccount(settings, ` ${WORK.key} `);
    expect(pinnedAccountKey(pinned.github)).toBe(WORK.key);
    expect(pinned.github.repos).toEqual(settings.github.repos);
    expect(pinned.github.login).toBe(settings.github.login);
    // 原对象不动；取消指定后和没指定过的设置完全一样。
    expect(pinnedAccountKey(settings.github)).toBe(UNPINNED_ACCOUNT_KEY);
    expect(withPinnedAccount(pinned, UNPINNED_ACCOUNT_KEY)).toEqual(settings);
  });
});

describe("issueIntakeDraft with a pinned GitHub account", () => {
  it("round-trips the pin and counts changing it as an unsaved edit", () => {
    const { settings } = intakeView();
    const pinned = withPinnedAccount(settings, WORK.key);
    const draft = draftFromSettings(pinned);
    expect(draft.githubAccountKey).toBe(WORK.key);
    expect(settingsFromDraft(draft, pinned)).toEqual(pinned);
    expect(isDraftDirty(draft, pinned)).toBe(false);
    expect(isDraftDirty({ ...draft, githubAccountKey: PERSONAL.key }, pinned)).toBe(true);
    // 没指定的旧设置往返后不多出字段。
    expect(settingsFromDraft(draftFromSettings(settings), settings)).toEqual(settings);
  });
});
