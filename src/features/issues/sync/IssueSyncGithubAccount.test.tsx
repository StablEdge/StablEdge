import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
}));

import { useForgeStore } from "../../git-actions/forgeStore";
import { useIntakeStore } from "../intake/intakeStore";
import { intakeView } from "../intake/intakeTestFixtures";
import { IssueSyncGithubAccount } from "./IssueSyncGithubAccount";
import { useIssueSyncStore } from "./issueSyncStore";

const PERSONAL = {
  platform: "github",
  host: "github.com",
  login: "me",
  key: "github|github.com|me",
};
const WORK = {
  platform: "github",
  host: "github.com",
  login: "me-at-work",
  key: "github|github.com|me-at-work",
};
const GITLAB = { platform: "gitlab", host: "gitlab.com", login: "me", key: "gitlab|gitlab.com|me" };
const SELECT = "issue-sync-github-account-select";

interface SaveArgs {
  settings?: { github: { accountKey?: string; repos: string[]; login: string } };
}

/** 宿主：返回给定的账号与设置；保存时记下提交的设置并原样返回。 */
function host(accounts: unknown[], accountKey?: string, saveError?: Error) {
  const base = intakeView();
  let settings: unknown = accountKey
    ? { ...base.settings, github: { ...base.settings.github, accountKey } }
    : base.settings;
  invokeCmd.mockImplementation(async (cmd: string, args?: SaveArgs) => {
    if (cmd === CMD.FORGE_ACCOUNTS_LIST) return accounts;
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_GET) return { ...base, settings };
    if (cmd === CMD.ISSUE_INTAKE_SETTINGS_SAVE) {
      if (saveError) throw saveError;
      settings = args?.settings;
      return { ...base, settings };
    }
    if (cmd === CMD.ISSUE_SYNC_PLATFORMS) return [];
    return null;
  });
}

const calls = (cmd: string) => invokeCmd.mock.calls.filter(([name]) => name === cmd);

describe("IssueSyncGithubAccount", () => {
  beforeEach(() => {
    invokeCmd.mockReset();
    useForgeStore.setState(useForgeStore.getInitialState(), true);
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  it("stays hidden when only one github.com account is connected", async () => {
    host([PERSONAL, GITLAB]);
    render(<IssueSyncGithubAccount />);
    await waitFor(() => expect(calls(CMD.ISSUE_INTAKE_SETTINGS_GET)).toHaveLength(1));
    await waitFor(() => expect(useForgeStore.getState().accountsLoaded).toBe(true));
    expect(screen.queryByTestId(SELECT)).toBeNull();
  });

  it("offers the accounts, saves only the pin after re-reading settings, then refreshes", async () => {
    host([PERSONAL, WORK]);
    render(<IssueSyncGithubAccount />);
    const select = (await screen.findByTestId(SELECT)) as HTMLSelectElement;
    // 没指定：多一项「未指定」排在最前（文案里写明现在实际用的是谁，文案本身不在这里断言）。
    expect(select.value).toBe("");
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["", PERSONAL.key, WORK.key]);

    fireEvent.change(select, { target: { value: WORK.key } });
    await waitFor(() => expect(calls(CMD.ISSUE_SYNC_PLATFORMS)).toHaveLength(1));
    expect(calls(CMD.ISSUE_INTAKE_SETTINGS_GET)).toHaveLength(2);
    const saved = (calls(CMD.ISSUE_INTAKE_SETTINGS_SAVE)[0][1] as SaveArgs).settings;
    const before = intakeView().settings.github;
    expect(saved?.github).toEqual({ ...before, accountKey: WORK.key });
    // 指定之后不再有「未指定」这一项。
    await waitFor(() =>
      expect((screen.getByTestId(SELECT) as HTMLSelectElement).value).toBe(WORK.key),
    );
    expect(screen.getByTestId(SELECT).querySelectorAll("option")).toHaveLength(2);
  });

  it("treats a pin whose account was removed as unpinned", async () => {
    host([PERSONAL, WORK], "github|github.com|removed");
    render(<IssueSyncGithubAccount />);
    const select = (await screen.findByTestId(SELECT)) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options).toHaveLength(3);
  });

  it("shows the failure and keeps the previous choice when saving fails", async () => {
    host([PERSONAL, WORK], PERSONAL.key, new Error("keyring locked"));
    render(<IssueSyncGithubAccount />);
    const select = (await screen.findByTestId(SELECT)) as HTMLSelectElement;
    expect(select.value).toBe(PERSONAL.key);
    fireEvent.change(select, { target: { value: WORK.key } });
    expect(await screen.findByTestId("issue-sync-github-account-error")).toBeTruthy();
    expect((screen.getByTestId(SELECT) as HTMLSelectElement).value).toBe(PERSONAL.key);
    expect(calls(CMD.ISSUE_SYNC_PLATFORMS)).toHaveLength(0);
  });
});
