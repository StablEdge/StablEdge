import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  refreshGit: vi.fn(async () => undefined),
}));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../stores/gitStore", () => ({
  useGitStore: { getState: () => ({ refresh: mocks.refreshGit }) },
}));
vi.mock("./gitActionsStore", async () => {
  const { create } = await import("zustand");
  return { useGitActionsStore: create(() => ({ notice: null as unknown })) };
});

import { useGitActionsStore } from "./gitActionsStore";
import { useRepoInitStore } from "./repoInitStore";

const ROOT = "D:\\plain";
const IDENTITY = { name: "Ada", email: "ada@example.invalid", scope: "local" as const };

function identityMissing(): CommandError {
  return new CommandError({
    code: ERROR_CODE.GIT_OPS_IDENTITY_MISSING,
    message: "missing",
    retryable: false,
  });
}

function noticeKey(): string | undefined {
  return (useGitActionsStore.getState() as { notice: { key: string } | null }).notice?.key;
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.refreshGit.mockClear();
  useRepoInitStore.setState({ busyKey: null, identityPrompt: null, pendingKeys: {} });
  useGitActionsStore.setState({ notice: null });
});

describe("repoInitStore", () => {
  it("用户点击后才初始化，成功后刷新状态并提示", async () => {
    mocks.invokeCmd.mockResolvedValue({ initialized: true, repoRoot: ROOT });

    await expect(useRepoInitStore.getState().enable(ROOT)).resolves.toBe(true);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_ENSURE_REPO, {
      root: ROOT,
      identity: null,
    });
    expect(mocks.refreshGit).toHaveBeenCalledWith(ROOT);
    expect(noticeKey()).toBe("gitActions.notice.repoEnabled");
  });

  it("没有全局身份时弹出身份引导，填写后带身份重发", async () => {
    mocks.invokeCmd.mockRejectedValueOnce(identityMissing());
    await useRepoInitStore.getState().enable(ROOT);
    expect(useRepoInitStore.getState().identityPrompt).toEqual({ root: ROOT, invalid: false });
    expect(noticeKey()).toBeUndefined();

    mocks.invokeCmd.mockResolvedValueOnce({ initialized: true, repoRoot: ROOT });
    await useRepoInitStore.getState().enable(ROOT, IDENTITY);

    expect(mocks.invokeCmd).toHaveBeenLastCalledWith(CMD.GIT_ENSURE_REPO, {
      root: ROOT,
      identity: IDENTITY,
    });
    expect(useRepoInitStore.getState().identityPrompt).toBeNull();
  });

  it("填写的身份被拒绝时保留引导并标记无效", async () => {
    mocks.invokeCmd.mockRejectedValue(identityMissing());
    await useRepoInitStore.getState().enable(ROOT, IDENTITY);
    expect(useRepoInitStore.getState().identityPrompt).toEqual({ root: ROOT, invalid: true });
  });

  it("目录在别的仓库里时不初始化，只给提示", async () => {
    mocks.invokeCmd.mockResolvedValue({ initialized: false, repoRoot: ROOT });
    await expect(useRepoInitStore.getState().enable(ROOT)).resolves.toBe(false);
    expect(noticeKey()).toBe("gitActions.notice.repoNotInitialized");
  });

  it("新建项目勾选的初始化只取一次", () => {
    const store = useRepoInitStore.getState();
    store.requestOnOpen("D:/Plain/");
    expect(store.takePending(ROOT)).toBe(true);
    expect(useRepoInitStore.getState().takePending(ROOT)).toBe(false);
  });
});
