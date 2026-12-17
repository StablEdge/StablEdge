import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForgeAccountInfo, GitRemoteInfo } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  openExternal: vi.fn(async () => undefined),
  generation: 1,
  remotes: [] as unknown[],
}));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../platform/shell", () => ({ openExternal: mocks.openExternal }));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => SCOPE_TOKEN,
  currentAccountScopeGeneration: () => mocks.generation,
  isCurrentAccountScopeGeneration: (generation: number) => generation === mocks.generation,
}));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: {
    getState: () => ({ snapshotForPath: () => ({ remotes: mocks.remotes }) }),
  },
}));

const SCOPE_TOKEN = vi.hoisted(() => ({ generation: 1 }));

import {
  CI_POLL_INTERVAL_MS,
  ciKey,
  FORGE_ACCOUNTS_NOT_ARRAY,
  hasAccountFor,
  mrKey,
  openUrl,
  stopAllCiPolling,
  useForgeStore,
} from "./forgeStore";

const ROOT = "D:\\proj";
const ACCOUNT: ForgeAccountInfo = {
  key: "github|github.com|ada",
  platform: "github",
  host: "github.com",
  login: "ada",
  scopes: ["repo"],
  missingScopes: [],
  allowInsecureHttp: false,
  tokenMask: "ghp_****abcd",
  addedAt: "2025-01-01T00:00:00Z",
} as ForgeAccountInfo;

function remote(provider: string, host: string | null): GitRemoteInfo {
  return {
    name: "origin",
    provider,
    host,
    repo_path: "ada/repo",
    display_url: "",
    web_url: null,
    push_urls: [],
  } as GitRemoteInfo;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.invokeCmd.mockReset();
  mocks.openExternal.mockClear();
  mocks.generation = 1;
  mocks.remotes = [remote("github", "github.com")];
  useForgeStore.setState({
    scopeGeneration: 1,
    accounts: [ACCOUNT],
    accountsLoaded: true,
    accountsError: null,
    mrByBranch: {},
    ciByCommit: {},
    mrDialog: null,
    mrBusy: false,
    mrError: null,
  });
});

afterEach(() => {
  stopAllCiPolling();
  vi.useRealTimers();
});

describe("hasAccountFor", () => {
  it("只认首批平台且主机匹配（忽略大小写）", () => {
    expect(hasAccountFor([ACCOUNT], [remote("github", "GitHub.com")])).toBe(true);
    expect(hasAccountFor([ACCOUNT], [remote("gitlab", "gitlab.com")])).toBe(false);
    expect(hasAccountFor([ACCOUNT], [remote("gitea", "github.com")])).toBe(false);
    expect(hasAccountFor([], [remote("github", "github.com")])).toBe(false);
  });
});

describe("useForgeStore", () => {
  it("推送后查 MR，并轮询 CI 直到出结果", async () => {
    let ciCalls = 0;
    mocks.invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FORGE_MERGE_REQUEST_FIND) return null;
      if (cmd === CMD.FORGE_CI_STATUS) {
        ciCalls += 1;
        return {
          state: ciCalls < 2 ? "pending" : "success",
          webUrl: "https://ci",
          failedRuns: [],
          supported: true,
        };
      }
      throw new Error(`unexpected ${cmd}`);
    });

    await useForgeStore.getState().afterPush(ROOT, "feat", "c1");
    expect(useForgeStore.getState().mrByBranch[mrKey(ROOT, "feat")]).toBeNull();
    expect(useForgeStore.getState().ciByCommit[ciKey(ROOT, "c1")]?.state).toBe("pending");

    await vi.advanceTimersByTimeAsync(CI_POLL_INTERVAL_MS);
    expect(useForgeStore.getState().ciByCommit[ciKey(ROOT, "c1")]?.state).toBe("success");

    await vi.advanceTimersByTimeAsync(CI_POLL_INTERVAL_MS * 3);
    expect(ciCalls).toBe(2);
  });

  it("没有已连接账号时推送后不查平台", async () => {
    useForgeStore.setState({ accounts: [] });
    await useForgeStore.getState().afterPush(ROOT, "feat", "c1");
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("账号不对应仓库远端主机时推送后也不查平台", async () => {
    mocks.remotes = [remote("gitlab", "gitlab.example.com")];
    await useForgeStore.getState().afterPush(ROOT, "feat", "c1");
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("轮询已停止时，正在等待的一轮返回后不再排新计时器", async () => {
    let ciCalls = 0;
    let release: (value: unknown) => void = () => {};
    mocks.invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FORGE_MERGE_REQUEST_FIND) return null;
      ciCalls += 1;
      if (ciCalls === 2) return new Promise((resolve) => (release = resolve));
      return { state: "pending", webUrl: null, failedRuns: [], supported: true };
    });
    await useForgeStore.getState().afterPush(ROOT, "feat", "c1");
    await vi.advanceTimersByTimeAsync(CI_POLL_INTERVAL_MS);
    expect(ciCalls).toBe(2);
    stopAllCiPolling();
    release({ state: "pending", webUrl: null, failedRuns: [], supported: true });
    await vi.advanceTimersByTimeAsync(CI_POLL_INTERVAL_MS * 4);
    expect(ciCalls).toBe(2);
  });

  it("账号作用域变化后丢掉旧缓存，也不写入旧作用域的迟到结果", async () => {
    useForgeStore.setState({ mrByBranch: { [mrKey(ROOT, "feat")]: null } });
    let release: (value: unknown) => void = () => {};
    mocks.invokeCmd.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const pending = useForgeStore.getState().loadCi(ROOT, "c1");
    mocks.generation = 2;
    release({ state: "success", webUrl: null, failedRuns: [], supported: true });
    expect(await pending).toBeNull();
    expect(useForgeStore.getState().ciByCommit).toEqual({});

    mocks.invokeCmd.mockResolvedValue([]);
    await useForgeStore.getState().loadAccounts();
    const s = useForgeStore.getState();
    expect(s.scopeGeneration).toBe(2);
    expect(s.accounts).toEqual([]);
    expect(s.mrByBranch).toEqual({});
  });

  it("读取账号失败时记录错误，重试成功后清除", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(
      new CommandError({ code: ERROR_CODE.FORGE_STORE_FAILED, message: "x", retryable: false }),
    );
    await useForgeStore.getState().loadAccounts();
    expect(useForgeStore.getState().accountsError?.key).toBe(
      `gitActions.error.${ERROR_CODE.FORGE_STORE_FAILED}`,
    );
    mocks.invokeCmd.mockResolvedValueOnce([ACCOUNT]);
    await useForgeStore.getState().loadAccounts();
    expect(useForgeStore.getState().accountsError).toBeNull();
    expect(useForgeStore.getState().accounts).toEqual([ACCOUNT]);
  });

  it.each([
    ["null", null],
    ["对象", { accounts: [ACCOUNT] }],
  ])("读取账号返回 %s 时按失败处理，再次成功后清除", async (_label, payload) => {
    mocks.invokeCmd.mockResolvedValueOnce(payload);
    await expect(useForgeStore.getState().loadAccounts()).resolves.toBeUndefined();
    const failed = useForgeStore.getState();
    expect(failed.accountsError).not.toBeNull();
    expect(failed.accountsError?.detail).toContain(FORGE_ACCOUNTS_NOT_ARRAY);
    expect(failed.accounts).toEqual([]);
    expect(failed.accountsLoaded).toBe(true);

    mocks.invokeCmd.mockResolvedValueOnce([ACCOUNT]);
    await useForgeStore.getState().loadAccounts();
    expect(useForgeStore.getState().accountsError).toBeNull();
    expect(useForgeStore.getState().accounts).toEqual([ACCOUNT]);
  });

  it.each([
    ["null", null],
    ["对象", { accounts: [] }],
  ])("删除账号返回 %s 时返回错误提示且不改列表", async (_label, payload) => {
    mocks.invokeCmd.mockResolvedValueOnce(payload);
    const failure = await useForgeStore.getState().removeAccount(ACCOUNT.key);
    expect(failure).not.toBeNull();
    expect(failure?.detail).toContain(FORGE_ACCOUNTS_NOT_ARRAY);
    expect(useForgeStore.getState().accounts).toEqual([ACCOUNT]);
  });

  it("打开平台页面失败时不抛出", async () => {
    mocks.openExternal.mockRejectedValueOnce(new Error("denied"));
    expect(() => openUrl("https://x")).not.toThrow();
    await vi.runAllTimersAsync();
  });

  it("创建合并请求：目标为空时传 null，成功后打开链接", async () => {
    const created = {
      number: 12,
      url: "https://github.com/ada/repo/pull/12",
      title: "T",
      sourceBranch: "feat",
      targetBranch: "main",
      draft: false,
    };
    mocks.invokeCmd.mockResolvedValue(created);
    useForgeStore.getState().openMrDialog(ROOT, "feat");
    const ok = await useForgeStore.getState().createMergeRequest({
      root: ROOT,
      source: "feat",
      target: " ",
      title: "T",
      body: "",
      draft: true,
    });

    expect(ok).toBe(true);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_MERGE_REQUEST_CREATE, {
      root: ROOT,
      source: "feat",
      target: null,
      title: "T",
      body: "",
      draft: true,
    });
    expect(mocks.openExternal).toHaveBeenCalledWith(created.url);
    expect(useForgeStore.getState().mrDialog).toBeNull();
    expect(useForgeStore.getState().mrByBranch[mrKey(ROOT, "feat")]).toEqual(created);
  });

  it("添加账号失败：返回映射到 FORGE_* 文案的提示", async () => {
    mocks.invokeCmd.mockRejectedValue(
      new CommandError({ code: ERROR_CODE.FORGE_TOKEN_INVALID, message: "401", retryable: false }),
    );
    const failure = await useForgeStore
      .getState()
      .addAccount({ platform: "github", host: "github.com", token: "t", allowInsecureHttp: false });
    expect(failure?.key).toBe(`gitActions.error.${ERROR_CODE.FORGE_TOKEN_INVALID}`);
  });

  it("删除账号用宿主返回的列表替换", async () => {
    mocks.invokeCmd.mockResolvedValue([]);
    expect(await useForgeStore.getState().removeAccount(ACCOUNT.key)).toBeNull();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.FORGE_ACCOUNT_REMOVE, {
      key: ACCOUNT.key,
      scopeToken: SCOPE_TOKEN,
    });
    expect(useForgeStore.getState().accounts).toEqual([]);
  });
});
