import { describe, expect, it } from "vitest";
import type { GithubCredentialView } from "../../../generated/commands";
import {
  GITHUB_SYNC_CREDENTIAL,
  githubCredentialHint,
  githubCredentialLabel,
  githubForgeActionKey,
  githubSyncCredential,
  usesForgeAccount,
} from "./githubSyncCredential";
import { canDisconnect, connectionOf, hasCredential } from "./issueSyncLogic";
import { feishuInfo, githubInfo, GITHUB_NONE_VIEW } from "./issueSyncTestFixtures";
import { routeOptions } from "./syncRouteLogic";

const view = (overrides: Partial<GithubCredentialView> = {}): GithubCredentialView => ({
  kind: "forge",
  login: "octo",
  forgeTokenMissing: false,
  ...overrides,
});
const UNKNOWN_VIEW = view({ kind: "unknown", login: null });

const P = "issues.sync.credentials.github";

describe("githubSyncCredential", () => {
  it("only applies to GitHub", () => {
    expect(githubSyncCredential(feishuInfo())).toBeNull();
    expect(usesForgeAccount(feishuInfo())).toBe(false);
  });

  it("follows the host's credential source", () => {
    expect(githubSyncCredential(githubInfo({ githubCredential: view() }))).toEqual({
      state: GITHUB_SYNC_CREDENTIAL.FORGE,
      login: "octo",
      forgeTokenMissing: false,
    });
    expect(githubSyncCredential(githubInfo({ githubCredential: GITHUB_NONE_VIEW }))?.state).toBe(
      GITHUB_SYNC_CREDENTIAL.MISSING,
    );
    expect(githubSyncCredential(githubInfo({ githubCredential: UNKNOWN_VIEW }))?.state).toBe(
      GITHUB_SYNC_CREDENTIAL.UNKNOWN,
    );
  });

  it("has only one way to be connected: a stored field no longer counts", () => {
    // 以前旧的任务同步令牌存着（`storedFields` 里有 token）也算一种状态；现在宿主不再读它，
    // 即使状态里带了这个字段，也只按有没有代码托管账号算。
    const stale = githubInfo({
      credentialFields: ["token"],
      storedFields: ["token"],
      githubCredential: GITHUB_NONE_VIEW,
    });
    expect(githubSyncCredential(stale)?.state).toBe(GITHUB_SYNC_CREDENTIAL.MISSING);
    expect(hasCredential(stale)).toBe(false);
    expect(connectionOf(stale)).toBe("notConnected");
  });

  it("treats a host that does not report the source as no usable account", () => {
    expect(githubSyncCredential(githubInfo({ githubCredential: null }))?.state).toBe(
      GITHUB_SYNC_CREDENTIAL.MISSING,
    );
    expect(githubSyncCredential(githubInfo({ githubCredential: undefined }))?.state).toBe(
      GITHUB_SYNC_CREDENTIAL.MISSING,
    );
  });

  it("blank logins count as unknown identity", () => {
    const credential = githubSyncCredential(
      githubInfo({ githubCredential: view({ login: "  " }) }),
    );
    expect(credential?.login).toBeNull();
    expect(credential && githubCredentialLabel(credential)).toEqual({ key: `${P}.forgeBare` });
  });
});

describe("github credential copy", () => {
  const of = (info: Parameters<typeof githubSyncCredential>[0]) => {
    const credential = githubSyncCredential(info);
    if (!credential) throw new Error("expected a GitHub credential state");
    return credential;
  };
  const missing = () => of(githubInfo({ githubCredential: GITHUB_NONE_VIEW }));

  it("names the identity when the host knows it", () => {
    expect(githubCredentialLabel(of(githubInfo({ githubCredential: view() })))).toEqual({
      key: `${P}.forge`,
      params: { login: "octo" },
    });
    expect(githubCredentialLabel(missing())).toEqual({ key: `${P}.missing` });
    expect(githubCredentialLabel(of(githubInfo({ githubCredential: UNKNOWN_VIEW })))).toEqual({
      key: `${P}.unknown`,
    });
  });

  it("has nothing more to say once a forge account is in use", () => {
    expect(githubCredentialHint(of(githubInfo({ githubCredential: view() })))).toBeNull();
  });

  it("warns when the forge account lost its token: there is no fallback", () => {
    const lost = of(
      githubInfo({
        githubCredential: view({ kind: "none", login: null, forgeTokenMissing: true }),
      }),
    );
    expect(lost.state).toBe(GITHUB_SYNC_CREDENTIAL.MISSING);
    expect(githubCredentialHint(lost)).toEqual({ key: `${P}.hint.forgeTokenMissing`, warn: true });
  });

  it("points the missing state at the forge account and stays quiet when unreadable", () => {
    expect(githubCredentialHint(missing())).toEqual({ key: `${P}.hint.missing`, warn: false });
    expect(githubCredentialHint(of(githubInfo({ githubCredential: UNKNOWN_VIEW })))).toBeNull();
  });

  it("picks the button copy by state", () => {
    const forge = of(githubInfo({ githubCredential: view() }));
    expect(githubForgeActionKey(forge)).toBe(`${P}.manageForge`);
    expect(githubForgeActionKey(missing())).toBe(`${P}.openForge`);
  });
});

describe("connection state follows the forge account (A1, Q-159)", () => {
  it("counts a forge account as connected; GitHub has no credential fields", () => {
    const info = githubInfo();
    expect(info.credentialFields).toEqual([]);
    expect(connectionOf(info)).toBe("connected");
    expect(connectionOf(githubInfo({ binding: { enabled: true } }))).toBe("syncing");
    expect(connectionOf(githubInfo({ failedOutbox: 1 }))).toBe("failing");
  });

  it("stays not connected without a usable account, even though no field is missing", () => {
    expect(connectionOf(githubInfo({ githubCredential: GITHUB_NONE_VIEW }))).toBe("notConnected");
    expect(connectionOf(githubInfo({ githubCredential: UNKNOWN_VIEW }))).toBe("notConnected");
    expect(connectionOf(githubInfo({ githubCredential: null }))).toBe("notConnected");
  });

  it("offers disconnect for GitHub only while sync is on, with or without an account", () => {
    expect(canDisconnect(githubInfo())).toBe(false);
    expect(canDisconnect(githubInfo({ binding: null }))).toBe(false);
    expect(canDisconnect(githubInfo({ binding: { enabled: true } }))).toBe(true);
    // 只存着旧令牌的用户：没有可用账号，但同步还开着，仍然能停掉。
    expect(
      canDisconnect(githubInfo({ binding: { enabled: true }, githubCredential: GITHUB_NONE_VIEW })),
    ).toBe(true);
    // 其它平台断开会删凭据：存过字段就给。
    expect(canDisconnect(feishuInfo())).toBe(true);
    expect(canDisconnect(feishuInfo({ storedFields: [], binding: { enabled: true } }))).toBe(false);
  });

  it("makes the route selectable for a GitHub binding backed by a forge account", () => {
    const [option] = routeOptions([githubInfo({ binding: { enabled: true } })]);
    expect(option).toMatchObject({ platform: "github", target: "acme/app", enabled: true });
  });
});
