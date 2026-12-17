import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), generation: 1 }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
  currentAccountScopeGeneration: () => mocks.generation,
  isCurrentAccountScopeGeneration: (generation: number) => generation === mocks.generation,
}));

import { CommandError } from "../../../platform/invoke";
import { ISSUE_ERROR } from "../../../platform/issueErrorCodes";
import { connectionOf, syncCodeKey, syncErrorKey } from "./issueSyncLogic";
import { filledFields, useIssueSyncStore } from "./issueSyncStore";
import { feishuInfo, githubInfo, GITHUB_NONE_VIEW } from "./issueSyncTestFixtures";

describe("issueSyncStore", () => {
  beforeEach(() => {
    mocks.invokeCmd.mockReset();
    mocks.generation = 1;
    useIssueSyncStore.setState(useIssueSyncStore.getInitialState(), true);
  });

  it("submits only filled credential fields with the scope token", async () => {
    mocks.invokeCmd.mockResolvedValue([]);
    await useIssueSyncStore
      .getState()
      .saveCredentials("feishu_project", { plugin_id: " p1 ", plugin_secret: "", user_key: "u" });
    const call = mocks.invokeCmd.mock.calls.find(
      ([cmd]) => cmd === CMD.ISSUE_SYNC_CREDENTIALS_SAVE,
    );
    expect(call?.[1]).toEqual({
      platform: "feishu_project",
      fields: { plugin_id: "p1", user_key: "u" },
      scopeToken: "scope-token",
    });
    expect(useIssueSyncStore.getState().platforms).toEqual([]);
  });

  it("saves bindings with the last read revision and rereads even on conflict", async () => {
    const info = githubInfo({ binding: { revision: 3 } });
    useIssueSyncStore.setState({ platforms: [info] });
    mocks.invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.ISSUE_SYNC_BINDING_SAVE) {
        throw new CommandError({
          code: ISSUE_ERROR.ISSUE_SYNC_CONFLICT,
          message: "stale",
          retryable: false,
        });
      }
      return [githubInfo({ binding: { revision: 4 } })];
    });
    await expect(
      useIssueSyncStore
        .getState()
        .saveBinding({ platform: "github", target: " acme/app ", options: {}, enabled: true }),
    ).rejects.toThrow();
    const call = mocks.invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.ISSUE_SYNC_BINDING_SAVE);
    expect(call?.[1]).toMatchObject({
      input: { platform: "github", target: "acme/app", enabled: true, baseRevision: 3 },
    });
    expect(useIssueSyncStore.getState().platforms[0]?.binding?.revision).toBe(4);
  });

  it("drops results that arrive after the account scope changed", async () => {
    mocks.invokeCmd.mockImplementation(async () => {
      mocks.generation = 2;
      return [githubInfo()];
    });
    await useIssueSyncStore.getState().refresh();
    expect(useIssueSyncStore.getState().platforms).toEqual([]);
  });

  it("dismisses a conflict locally after the host accepts", async () => {
    useIssueSyncStore.setState({
      conflicts: [
        {
          id: "c1",
          issueId: "i",
          platform: "github",
          externalId: "7",
          link: "",
          detail: "",
          at: 1,
        },
      ],
    });
    mocks.invokeCmd.mockResolvedValue(null);
    await useIssueSyncStore.getState().dismissConflict("c1");
    expect(useIssueSyncStore.getState().conflicts).toEqual([]);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.ISSUE_SYNC_CONFLICT_DISMISS, {
      id: "c1",
      scopeToken: "scope-token",
    });
  });
});

describe("issueSyncLogic", () => {
  it("derives the connection state from the credential, failures and binding", () => {
    expect(connectionOf(githubInfo({ githubCredential: GITHUB_NONE_VIEW }))).toBe("notConnected");
    expect(connectionOf(feishuInfo({ storedFields: [] }))).toBe("notConnected");
    expect(connectionOf(githubInfo())).toBe("connected");
    expect(connectionOf(githubInfo({ binding: { enabled: true } }))).toBe("syncing");
    expect(connectionOf(githubInfo({ failedOutbox: 1 }))).toBe("failing");
  });

  it("maps only known sync codes to dedicated copy", () => {
    expect(syncCodeKey(ISSUE_ERROR.ISSUE_SYNC_AUTH_FAILED)).toBe(
      "issues.sync.error.ISSUE_SYNC_AUTH_FAILED",
    );
    expect(syncCodeKey(ISSUE_ERROR.ISSUE_STORE_FAILED)).toBe("issues.sync.error.generic");
    expect(syncErrorKey(new Error("x"))).toBe("issues.sync.error.generic");
    expect(filledFields({ a: " ", b: "x" })).toEqual({ b: "x" });
  });
});
