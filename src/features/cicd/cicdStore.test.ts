import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CicdProject, CicdRun, CicdRunUpdate } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  notify: vi.fn(async () => true),
}));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../platform/notification", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/notification")>()),
  sendDesktopNotification: mocks.notify,
}));

import { handleDownloadProgress, handleRunUpdate } from "./cicdEvents";
import { commitKey, runKey } from "./cicdLogic";
import { cicdRunTabId, cicdRunTabTitle, openCicdRunTab } from "./cicdRunTab";
import { useCicdStore } from "./cicdStore";
import { useEditorStore } from "../../stores/editorStore";
import { initI18n } from "../../i18n";

const ROOT = "D:\\Proj";
const PROJECT: CicdProject = {
  status: "ready",
  repoRoot: "D:\\Proj",
  remote: "origin",
  remotes: ["origin"],
  platform: "github",
  host: "github.com",
  repoPath: "me/proj",
  accountKey: "github|github.com|me",
  candidates: [],
  canWrite: true,
  hasConfig: true,
};
const RUN: CicdRun = {
  id: "42",
  number: 7,
  name: "Build",
  configPath: null,
  branch: "main",
  commit: "c1",
  event: "push",
  state: "running",
  webUrl: null,
  createdAt: null,
  updatedAt: null,
  attempt: 1,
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

function update(patch: Partial<CicdRunUpdate> = {}): CicdRunUpdate {
  return {
    repoRoot: "d:/proj",
    origin: "push",
    threadId: null,
    run: RUN,
    commit: "c1",
    previous: "queued",
    ...patch,
  };
}

beforeEach(() => {
  mocks.invokeCmd.mockReset();
  mocks.notify.mockClear();
  useCicdStore.setState(useCicdStore.getInitialState(), true);
});

describe("cicdStore", () => {
  it("项目对齐与提交状态按仓库根缓存", async () => {
    route({
      [CMD.CICD_PROJECT]: () => PROJECT,
      [CMD.CICD_COMMIT_RUNS]: () => ({ commit: "c1", runs: [RUN], overall: "running" }),
    });
    await useCicdStore.getState().loadProject(ROOT);
    await useCicdStore.getState().loadCommit(ROOT, "c1");
    const state = useCicdStore.getState();
    expect(state.projects["d:/proj"]?.status).toBe("ready");
    expect(state.commits[commitKey(ROOT, "c1")]?.overall).toBe("running");
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_PROJECT, { rootPath: ROOT });
  });

  it("项目读取失败记成 cicd.error 提示", async () => {
    route({
      [CMD.CICD_PROJECT]: () =>
        new CommandError({ code: ERROR_CODE.CICD_STORE_FAILED, message: "io", retryable: false }),
    });
    expect(await useCicdStore.getState().loadProject(ROOT)).toBeNull();
    expect(useCicdStore.getState().projectErrors["d:/proj"]?.key).toBe(
      `cicd.error.${ERROR_CODE.CICD_STORE_FAILED}`,
    );
  });

  it("推送后登记跟踪：宿主接手才返回 true 并拉一次提交状态；没有提交不调宿主", async () => {
    route({
      [CMD.CICD_TRACK_PUSH]: () => true,
      [CMD.CICD_COMMIT_RUNS]: () => ({ commit: "c1", runs: [], overall: null }),
    });
    expect(await useCicdStore.getState().trackPush(ROOT, "main", null)).toBe(false);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
    expect(await useCicdStore.getState().trackPush(ROOT, "main", "c1")).toBe(true);
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_TRACK_PUSH, {
      rootPath: ROOT,
      branch: "main",
      commit: "c1",
    });
    route({ [CMD.CICD_TRACK_PUSH]: () => new Error("offline") });
    expect(await useCicdStore.getState().trackPush(ROOT, "main", "c1")).toBe(false);
  });

  it("运行变化：用界面原始根重拉已缓存的提交状态与运行详情，未缓存的不拉", async () => {
    route({
      [CMD.CICD_PROJECT]: () => PROJECT,
      [CMD.CICD_COMMIT_RUNS]: () => ({ commit: "c1", runs: [RUN], overall: "running" }),
      [CMD.CICD_RUN_DETAIL]: () => ({ run: RUN, jobs: [], artifacts: [] }),
    });
    const store = useCicdStore.getState();
    await store.loadProject(ROOT);
    await store.loadCommit(ROOT, "c1");
    await store.loadDetail(ROOT, "42");
    mocks.invokeCmd.mockClear();

    store.applyUpdate(update());
    await vi.waitFor(() => expect(mocks.invokeCmd).toHaveBeenCalledTimes(2));
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_COMMIT_RUNS, {
      rootPath: ROOT,
      commit: "c1",
    });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_RUN_DETAIL, {
      rootPath: ROOT,
      runId: "42",
    });

    mocks.invokeCmd.mockClear();
    store.applyUpdate(update({ commit: "other", run: { ...RUN, id: "99" } }));
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("最近运行：按分支过滤缓存；运行变化时按同一过滤重拉；失败记错误", async () => {
    route({ [CMD.CICD_RECENT_RUNS]: () => [RUN] });
    const store = useCicdStore.getState();
    await store.loadRecent(ROOT, "main");
    expect(useCicdStore.getState().recent["d:/proj"]).toEqual({ branch: "main", runs: [RUN] });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_RECENT_RUNS, {
      rootPath: ROOT,
      branch: "main",
    });

    mocks.invokeCmd.mockClear();
    store.applyUpdate(update({ commit: "other" }));
    await vi.waitFor(() =>
      expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_RECENT_RUNS, {
        rootPath: ROOT,
        branch: "main",
      }),
    );

    route({
      [CMD.CICD_RECENT_RUNS]: () =>
        new CommandError({ code: ERROR_CODE.CICD_NOT_AVAILABLE, message: "na", retryable: false }),
    });
    await store.loadRecent(ROOT, null);
    expect(useCicdStore.getState().recentErrors["d:/proj"]?.key).toBe(
      `cicd.error.${ERROR_CODE.CICD_NOT_AVAILABLE}`,
    );
  });

  it("下载：完成后记下本地目录；失败记错误；进度事件合并进同一条记录", async () => {
    route({
      [CMD.CICD_ARTIFACT_DOWNLOAD]: () => "C:\\Users\\me\\Downloads\\StablEdge\\cicd\\proj\\7",
    });
    const path = await useCicdStore.getState().download(ROOT, "42", "a1");
    expect(path).toContain("StablEdge");
    expect(useCicdStore.getState().downloads.a1).toMatchObject({ done: true, error: null, path });

    handleDownloadProgress({
      artifactId: "a2",
      receivedBytes: 10,
      totalBytes: 100,
      path: null,
      done: false,
    });
    expect(useCicdStore.getState().downloads.a2).toMatchObject({
      receivedBytes: 10,
      totalBytes: 100,
      done: false,
    });

    route({
      [CMD.CICD_ARTIFACT_DOWNLOAD]: () =>
        new CommandError({ code: ERROR_CODE.CICD_DOWNLOAD_FAILED, message: "x", retryable: false }),
    });
    expect(await useCicdStore.getState().download(ROOT, "42", "a2")).toBeNull();
    expect(useCicdStore.getState().downloads.a2?.error?.key).toBe(
      `cicd.error.${ERROR_CODE.CICD_DOWNLOAD_FAILED}`,
    );
  });

  it("运行操作失败写入 opNotice，成功后重拉详情", async () => {
    route({
      [CMD.CICD_RUN_OP]: () => null,
      [CMD.CICD_RUN_DETAIL]: () => ({ run: RUN, jobs: [], artifacts: [] }),
    });
    expect(await useCicdStore.getState().runOp(ROOT, "42", "cancel")).toBe(true);
    expect(useCicdStore.getState().details[runKey(ROOT, "42")]?.run.id).toBe("42");
    route({
      [CMD.CICD_RUN_OP]: () =>
        new CommandError({ code: ERROR_CODE.CICD_READ_ONLY, message: "ro", retryable: false }),
    });
    expect(await useCicdStore.getState().runOp(ROOT, "42", "retry_failed")).toBe(false);
    expect(useCicdStore.getState().opNotice?.key).toBe(`cicd.error.${ERROR_CODE.CICD_READ_ONLY}`);
  });
});

describe("cicd_run_updated 通知", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("进入终态时发一次桌面通知，带去重键；运行中不通知", () => {
    handleRunUpdate(update({ previous: "queued", run: RUN }));
    expect(mocks.notify).not.toHaveBeenCalled();
    handleRunUpdate(
      update({ previous: "running", run: { ...RUN, state: "failed" }, threadId: "t1" }),
    );
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith(
      "CI/CD 失败：Build",
      "main · c1",
      { kind: "thread", thread_id: "t1" },
      // 原断言没有 topic：0.4.6 系统通知按主题分开关，CI/CD 归「定时与任务」。
      { kind: "info", dedupeKey: "cicd:42:failed", topic: "task" },
    );
  });
});

describe("运行详情标签", () => {
  it("同一运行只开一个标签，再次打开只激活", () => {
    useEditorStore.setState({ tabs: [], activeKey: null });
    openCicdRunTab(ROOT, RUN);
    openCicdRunTab(ROOT, RUN);
    const { tabs, activeKey } = useEditorStore.getState();
    expect(tabs.filter((t) => t.kind === "cicd_run")).toHaveLength(1);
    expect(activeKey).toBe(cicdRunTabId(ROOT, "42"));
    expect(cicdRunTabTitle(RUN)).toBe("Build #7");
    expect(cicdRunTabTitle({ name: "x".repeat(40), number: null })).toHaveLength(32);
  });
});
