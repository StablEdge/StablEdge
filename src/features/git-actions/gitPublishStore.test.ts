import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  refreshGit: vi.fn(async () => undefined),
  afterPush: vi.fn(async () => undefined),
  trackPush: vi.fn(async () => false),
  snapshot: null as null | {
    tracking: { upstream: string | null } | null;
    headCommit: string | null;
  },
}));

vi.mock("../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../platform/invoke")>();
  return { ...actual, invokeCmd: mocks.invokeCmd };
});
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/gitStore", () => ({
  useGitStore: {
    getState: () => ({ refresh: mocks.refreshGit, snapshotForPath: () => mocks.snapshot }),
  },
}));
vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ activeThreadId: "t1" }) },
}));
vi.mock("../../stores/modelStore", () => ({
  useModelStore: { getState: () => ({}) },
  resolveThreadModelKey: () => "model-a",
}));
vi.mock("./forgeStore", () => ({
  useForgeStore: { getState: () => ({ afterPush: mocks.afterPush }) },
}));
vi.mock("../cicd/cicdStore", () => ({
  useCicdStore: { getState: () => ({ trackPush: mocks.trackPush }) },
}));
vi.mock("./gitActionsStore", () => ({
  useGitActionsStore: { setState: vi.fn() },
}));

import { checkedPaths, isChecked, useGitPublishStore } from "./gitPublishStore";

const ROOT = "D:\\proj";
const CHANGES = [
  { path: "D:\\proj\\a.ts", status: "modified" as const, mtime_ms: null },
  { path: "D:\\proj\\debug.log", status: "untracked" as const, mtime_ms: null },
];
const PUSH_OK = {
  remote: "origin",
  branch: "main",
  remoteBranch: "main",
  commits: 1,
  outcome: "ok",
  results: [{ url: "https://x/r.git", ok: true, status: "pushed", code: null, message: "" }],
  tracking: { upstream: "origin/main", ahead: 0, behind: 0, upstream_gone: false },
};

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>): void {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected ${cmd}`);
    const out = handler(args);
    if (out instanceof Error) throw out;
    return out;
  });
}

function cmdError(code: string): CommandError {
  return new CommandError({ code, message: `${code} detail`, retryable: false });
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.refreshGit.mockClear();
  mocks.afterPush.mockClear();
  mocks.trackPush.mockReset();
  mocks.trackPush.mockResolvedValue(false);
  mocks.snapshot = { tracking: { upstream: "origin/main" }, headCommit: "abc123" };
  useGitPublishStore.setState({
    dialog: null,
    drafts: {},
    busyByRoot: {},
    error: null,
    pushResult: null,
    resultRoot: null,
  });
});

describe("提交勾选", () => {
  it("默认勾选已跟踪改动、不勾选未跟踪文件；显式选择优先", () => {
    expect(checkedPaths(undefined, CHANGES)).toEqual(["D:\\proj\\a.ts"]);
    const draft = {
      checked: { "D:\\proj\\debug.log": true, "D:\\proj\\a.ts": false },
      message: "",
    };
    expect(isChecked(draft, CHANGES[0])).toBe(false);
    expect(checkedPaths(draft, CHANGES)).toEqual(["D:\\proj\\debug.log"]);
  });
});

describe("gitPublishStore", () => {
  it("提交只发勾选路径，成功后清空草稿并关闭弹窗", async () => {
    route({ [CMD.GIT_COMMIT]: () => ({ commit: "abc", short: "abc", branch: "main" }) });
    const store = useGitPublishStore.getState();
    store.openCommit(ROOT);
    store.setMessage(ROOT, "feat: x");
    await store.commit(ROOT, ["D:\\proj\\a.ts"], false);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_COMMIT, {
      root: ROOT,
      request: { paths: ["D:\\proj\\a.ts"], message: "feat: x", mode: "normal" },
    });
    expect(useGitPublishStore.getState().drafts).toEqual({});
    expect(useGitPublishStore.getState().dialog).toBeNull();
  });

  it("完成合并模式不传路径", async () => {
    route({ [CMD.GIT_COMMIT]: () => ({ commit: "m", short: "m", branch: "main" }) });
    useGitPublishStore.getState().openCommit(ROOT, "merge");
    await useGitPublishStore.getState().commit(ROOT, ["ignored"], false);
    expect(mocks.invokeCmd.mock.calls[0][1]).toMatchObject({
      request: { paths: [], message: "", mode: "merge" },
    });
  });

  it("提交并推送：无上游时 setUpstream，成功后交给平台查 MR / CI", async () => {
    mocks.snapshot = { tracking: { upstream: null }, headCommit: "abc123" };
    route({
      [CMD.GIT_COMMIT]: () => ({ commit: "abc", short: "abc", branch: "feat" }),
      [CMD.GIT_PUSH]: () => ({ ...PUSH_OK, branch: "feat" }),
    });
    useGitPublishStore.getState().openCommit(ROOT);
    await useGitPublishStore.getState().commit(ROOT, ["D:\\proj\\a.ts"], true);

    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.GIT_PUSH, {
      root: ROOT,
      request: { remote: null, setUpstream: true, url: null },
    });
    expect(mocks.afterPush).toHaveBeenCalledWith(ROOT, "feat", "abc123");
    expect(useGitPublishStore.getState().dialog).toBeNull();
  });

  it("推送成功后先登记 CI/CD 跟踪：宿主接手时平台 store 只查合并请求、不再轮询 CI", async () => {
    mocks.trackPush.mockResolvedValue(true);
    route({ [CMD.GIT_PUSH]: () => ({ ...PUSH_OK, branch: "feat" }) });
    await useGitPublishStore.getState().push(ROOT);

    expect(mocks.trackPush).toHaveBeenCalledWith(ROOT, "feat", "abc123");
    expect(mocks.afterPush).toHaveBeenCalledWith(ROOT, "feat", null);
  });

  it("推送失败保留提交：弹窗不关，错误标记 committed 且带错误码", async () => {
    route({
      [CMD.GIT_COMMIT]: () => ({ commit: "abc", short: "abc", branch: "main" }),
      [CMD.GIT_PUSH]: () => cmdError(ERROR_CODE.GIT_OPS_PUSH_REJECTED),
    });
    useGitPublishStore.getState().openCommit(ROOT);
    await useGitPublishStore.getState().commit(ROOT, ["D:\\proj\\a.ts"], true);

    const state = useGitPublishStore.getState();
    expect(state.dialog).not.toBeNull();
    expect(state.error).toMatchObject({
      committed: true,
      code: ERROR_CODE.GIT_OPS_PUSH_REJECTED,
      notice: { key: `gitActions.error.${ERROR_CODE.GIT_OPS_PUSH_REJECTED}` },
    });
    expect(mocks.afterPush).not.toHaveBeenCalled();
  });

  it("钩子失败：错误码保留，草稿不清空", async () => {
    route({ [CMD.GIT_COMMIT]: () => cmdError(ERROR_CODE.GIT_OPS_HOOK_FAILED) });
    const store = useGitPublishStore.getState();
    store.openCommit(ROOT);
    store.setMessage(ROOT, "wip");
    await store.commit(ROOT, ["D:\\proj\\a.ts"], false);

    const state = useGitPublishStore.getState();
    expect(state.error).toMatchObject({ committed: false, code: ERROR_CODE.GIT_OPS_HOOK_FAILED });
    expect(Object.values(state.drafts)[0]?.message).toBe("wip");
  });

  it("AI 起草把结果填进提交信息，用当前对话的模型与界面语言", async () => {
    route({
      [CMD.GIT_COMMIT_MESSAGE_SUGGEST]: () => ({
        message: "fix: y",
        truncated: false,
        namesOnly: [],
      }),
    });
    await useGitPublishStore.getState().suggest(ROOT, ["D:\\proj\\a.ts"]);
    expect(mocks.invokeCmd.mock.calls[0][1]).toMatchObject({
      request: { kind: "commit", paths: ["D:\\proj\\a.ts"], target: null, modelKey: "model-a" },
    });
    expect(Object.values(useGitPublishStore.getState().drafts)[0]?.message).toBe("fix: y");
  });

  it("AI 起草期间用户改了提交信息：不覆盖", async () => {
    let release: (value: unknown) => void = () => {};
    mocks.invokeCmd.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const pending = useGitPublishStore.getState().suggest(ROOT, ["D:\\proj\\a.ts"]);
    useGitPublishStore.getState().setMessage(ROOT, "mine");
    release({ message: "fix: y", truncated: false, namesOnly: [] });
    await pending;
    expect(Object.values(useGitPublishStore.getState().drafts)[0]?.message).toBe("mine");
  });

  it("另一个仓库的提交完成时不关闭当前弹窗，其失败也不显示在当前弹窗", async () => {
    const OTHER = "D:\\other";
    let release: (value: unknown) => void = () => {};
    mocks.invokeCmd.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    useGitPublishStore.getState().openCommit(ROOT);
    const pending = useGitPublishStore.getState().commit(ROOT, ["D:\\proj\\a.ts"], false);
    useGitPublishStore.getState().openCommit(OTHER);
    release({ commit: "abc", short: "abc", branch: "main" });
    await pending;
    expect(useGitPublishStore.getState().dialog?.root).toBe(OTHER);

    route({ [CMD.GIT_COMMIT]: () => cmdError(ERROR_CODE.GIT_OPS_HOOK_FAILED) });
    await useGitPublishStore.getState().commit(ROOT, ["D:\\proj\\a.ts"], false);
    const state = useGitPublishStore.getState();
    expect(state.resultRoot).not.toBe(OTHER.toLowerCase().replace(/\\/g, "/"));
    expect(state.dialog?.root).toBe(OTHER);
  });
});
