import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ForgeAccountInfo } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn(), generation: 1 }));
const SCOPE_TOKEN = vi.hoisted(() => ({ generation: 1 }));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../platform/shell", () => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => SCOPE_TOKEN,
  currentAccountScopeGeneration: () => mocks.generation,
  isCurrentAccountScopeGeneration: (generation: number) => generation === mocks.generation,
}));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: { getState: () => ({ snapshotForPath: () => null }) },
}));

import { forgeCliTool, importFallback } from "./forgeCliImport";
import {
  cancelDeviceFlow,
  importFromGh,
  importFromGlab,
  pollDeviceFlow,
  startDeviceFlow,
} from "./forgeOnboard";
import { useForgeStore } from "./forgeStore";

const ACCOUNT = {
  key: "github/github.com/ada",
  platform: "github",
  host: "github.com",
  login: "ada",
  scopes: ["repo", "read:org"],
  missingScopes: [],
  allowInsecureHttp: false,
  tokenMask: "gho_****",
  addedAt: "2026-01-01T00:00:00Z",
  origin: "gh_import",
  reauthRequired: false,
} as unknown as ForgeAccountInfo;

function hostError(code: string): CommandError {
  return new CommandError({ code, message: "x", retryable: false });
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.generation = 1;
  useForgeStore.setState({ accounts: [], scopeGeneration: 1 });
});

describe("importFromGh", () => {
  it("带作用域调用导入命令，成功后并入账号列表", async () => {
    mocks.invokeCmd.mockResolvedValueOnce(ACCOUNT);
    expect(await importFromGh({ host: " github.com " })).toBeNull();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_GH_IMPORT, {
      host: "github.com",
      reference: false,
      allowInsecureHttp: false,
      scopeToken: SCOPE_TOKEN,
    });
    expect(useForgeStore.getState().accounts).toEqual([ACCOUNT]);
  });

  it("别的服务器、跟随 gh 的登录、明文地址都原样交给宿主", async () => {
    mocks.invokeCmd.mockResolvedValueOnce(ACCOUNT);
    const input = { host: "http://ghe.corp.example", reference: true, allowInsecureHttp: true };
    expect(await importFromGh(input)).toBeNull();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_GH_IMPORT, {
      ...input,
      scopeToken: SCOPE_TOKEN,
    });
  });

  it("gh 未安装时给出专门文案", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(hostError("FORGE_GH_NOT_INSTALLED"));
    const notice = await importFromGh({ host: "github.com" });
    expect(notice?.key).toBe("gitActions.error.FORGE_GH_NOT_INSTALLED");
    expect(useForgeStore.getState().accounts).toEqual([]);
  });

  it("作用域在导入期间变了就不写缓存", async () => {
    mocks.invokeCmd.mockImplementationOnce(async () => {
      mocks.generation = 2;
      return ACCOUNT;
    });
    expect(await importFromGh({ host: "github.com" })).toBeNull();
    expect(useForgeStore.getState().accounts).toEqual([]);
  });
});

describe("importFromGlab", () => {
  const GITLAB_ACCOUNT = {
    ...ACCOUNT,
    key: "gitlab/gitlab.corp.example/ada",
    platform: "gitlab",
    host: "gitlab.corp.example",
    origin: "glab_import",
  } as unknown as ForgeAccountInfo;

  it("带主机和作用域调用导入命令，成功后并入账号列表", async () => {
    mocks.invokeCmd.mockResolvedValueOnce(GITLAB_ACCOUNT);
    expect(await importFromGlab({ host: "gitlab.corp.example" })).toBeNull();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_GLAB_IMPORT, {
      host: "gitlab.corp.example",
      allowInsecureHttp: false,
      scopeToken: SCOPE_TOKEN,
    });
    expect(useForgeStore.getState().accounts).toEqual([GITLAB_ACCOUNT]);
  });

  it("glab 是用浏览器登录的：不导入，退路是粘贴个人令牌", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(hostError("FORGE_GLAB_TOKEN_EXPIRING"));
    const notice = await importFromGlab({ host: "gitlab.com" });
    expect(notice?.key).toBe("gitActions.error.FORGE_GLAB_TOKEN_EXPIRING");
    expect(importFallback(notice, false)).toBe("token");
    expect(useForgeStore.getState().accounts).toEqual([]);
  });
});

describe("导入的工具与退路", () => {
  it("GitHub 用 gh，GitLab 用 glab，Gitee 没有", () => {
    expect(forgeCliTool("github")).toBe("gh");
    expect(forgeCliTool("gitlab")).toBe("glab");
    expect(forgeCliTool("gitee")).toBeNull();
  });

  it("短期令牌：github.com 改用设备码，别的服务器改为粘贴令牌；其余失败没有退路", () => {
    const expiring = { key: "gitActions.error.FORGE_GH_TOKEN_EXPIRING" };
    expect(importFallback(expiring, true)).toBe("device");
    expect(importFallback(expiring, false)).toBe("token");
    expect(importFallback({ key: "gitActions.error.FORGE_GH_NOT_INSTALLED" }, true)).toBeNull();
    expect(importFallback(null, true)).toBeNull();
  });
});

describe("device flow", () => {
  it("开始、等待、完成", async () => {
    const start = {
      flowId: "f1",
      verificationUrl: "https://github.com/login/device",
      userCode: "AB-12",
      expiresIn: 900,
      interval: 5,
    };
    mocks.invokeCmd.mockResolvedValueOnce(start);
    expect(await startDeviceFlow("github", "github.com")).toEqual({ start });
    expect(mocks.invokeCmd).toHaveBeenLastCalledWith(CMD.FORGE_OAUTH_START, {
      platform: "github",
      host: "github.com",
      scopeToken: SCOPE_TOKEN,
    });
    mocks.invokeCmd.mockResolvedValueOnce({ completed: false, account: null });
    expect(await pollDeviceFlow("f1")).toEqual({ status: "pending" });
    mocks.invokeCmd.mockResolvedValueOnce({ completed: true, account: ACCOUNT });
    expect(await pollDeviceFlow("f1")).toEqual({ status: "done", account: ACCOUNT });
    expect(mocks.invokeCmd).toHaveBeenLastCalledWith(CMD.FORGE_OAUTH_POLL, {
      flowId: "f1",
      scopeToken: SCOPE_TOKEN,
    });
    expect(useForgeStore.getState().accounts).toEqual([ACCOUNT]);
  });

  it("GitLab 不支持时返回提示；拒绝授权报对应错误码", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(hostError("FORGE_NOT_SUPPORTED"));
    const result = await startDeviceFlow("gitlab", "gitlab.com");
    expect("notice" in result && result.notice.key).toBe("gitActions.error.FORGE_NOT_SUPPORTED");
    mocks.invokeCmd.mockRejectedValueOnce(hostError("FORGE_OAUTH_DENIED"));
    const polled = await pollDeviceFlow("f1");
    expect(polled.status === "error" && polled.notice.key).toBe(
      "gitActions.error.FORGE_OAUTH_DENIED",
    );
  });

  it("取消只发 flowId", async () => {
    mocks.invokeCmd.mockResolvedValueOnce(null);
    cancelDeviceFlow("f1");
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_OAUTH_CANCEL, { flowId: "f1" });
  });
});
