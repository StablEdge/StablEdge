// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsWatchChangedPayload } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { createWorkspaceTreeCache } from "../workspace-cache";
import { useTreeReloadState } from "../../components/Layout/projectFiles/useTreeReloadState";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useGitStore } from "../../stores/gitStore";
import { FS_WATCH_PREF_OFF, PREF_KEY_FS_WATCH_ENABLED } from "./constants";
import { dispatchFsWatchChange, resetFsWatchTrackerForTest } from "./fsWatchTracker";

const mocks = vi.hoisted(() => ({
  handler: null as null | ((event: { payload: FsWatchChangedPayload }) => void),
  unlisten: vi.fn(),
  listen: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("../../platform/listen", () => ({
  listenHostEvent: (name: string, handler: typeof mocks.handler) => {
    mocks.listen(name);
    mocks.handler = handler;
    return Promise.resolve(mocks.unlisten);
  },
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd: (cmd: string, args: unknown) => {
    mocks.invoke(cmd, args);
    return Promise.resolve({ enabled: true, watching: [], skipped: [] });
  },
}));

const notifyDiskChanged = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../editor/disk-sync/diskSync", () => ({
  notifyDiskChanged,
  DISK_SYNC_SOURCE: { FS_WATCH: "fs-watch" },
}));

const LIMITS = { maxWorkspaces: 4, maxNodesPerWorkspace: 100 };
const ROOT = "D:\\ws\\app";
const entry = (path: string) => ({ name: path.split("\\").pop() ?? path, path, is_dir: true });

function payload(overrides: Partial<FsWatchChangedPayload>): FsWatchChangedPayload {
  return {
    root: ROOT,
    dirs: [],
    removed: [],
    overflow: false,
    tracked_changed: false,
    stopped: false,
    changed_files: [],
    changed_files_overflow: false,
    ...overrides,
  };
}

const flush = () => act(async () => await Promise.resolve());
const bumpFileTree = vi.fn();
const gitRefresh = vi.fn(async () => {});
const originalWorkspace = useWorkspaceStore.getState();
const originalGitRefresh = useGitStore.getState().refresh;

function setActiveProject(uuid: string | null) {
  useWorkspaceStore.setState({
    state: uuid
      ? ({ active_workspace: { uuid, path: ROOT, kind: "local" } } as never)
      : ({ active_workspace: null } as never),
  });
}

beforeEach(() => {
  resetFsWatchTrackerForTest();
  mocks.handler = null;
  mocks.unlisten.mockClear();
  mocks.listen.mockClear();
  mocks.invoke.mockClear();
  bumpFileTree.mockClear();
  gitRefresh.mockClear();
  notifyDiskChanged.mockClear();
  useUiPreferences.setState({ values: {} });
  useWorkspaceStore.setState({ bumpFileTree });
  useGitStore.setState({ refresh: gitRefresh });
  setActiveProject("ws-a");
});

afterEach(() => {
  resetFsWatchTrackerForTest();
  useWorkspaceStore.setState(originalWorkspace, true);
  useGitStore.setState({ refresh: originalGitRefresh });
});

function mountTree(cacheKey: string, root: string) {
  const tree = createWorkspaceTreeCache(LIMITS);
  const cache = tree.view(cacheKey);
  const hook = renderHook(
    ({ current, path }: { current: typeof cache; path: string }) =>
      useTreeReloadState(current, path),
    { initialProps: { current: cache, path: root } },
  );
  return { tree, cache, hook };
}

describe("fs_watch 前端接入", () => {
  it("收到事件只刷新受影响目录，删除的路径丢缓存子树", async () => {
    const { cache, hook } = mountTree("ws-a", ROOT);
    cache.set(`${ROOT}\\src`, [entry(`${ROOT}\\src\\a`)]);
    cache.set(`${ROOT}\\docs`, [entry(`${ROOT}\\docs\\b`)]);
    cache.set(`${ROOT}\\old`, [entry(`${ROOT}\\old\\c`)]);
    await flush();
    expect(mocks.listen).toHaveBeenCalledWith(EVENT.HOST.FS_WATCH_CHANGED);
    expect(mocks.invoke).toHaveBeenCalledWith(CMD.FS_WATCH_TRACK_ROOTS, { roots: [ROOT] });

    act(() =>
      mocks.handler?.({
        payload: payload({
          dirs: [`${ROOT}\\src`, "E:\\other\\x"],
          removed: [`${ROOT}\\old`],
          tracked_changed: true,
        }),
      }),
    );
    expect(hook.result.current.reloadVersions[`${ROOT}\\src`]).toBe(1);
    expect(hook.result.current.reloadVersions[`${ROOT}\\docs`]).toBeUndefined();
    expect(hook.result.current.reloadVersions["E:\\other\\x"]).toBeUndefined();
    expect(cache.get(`${ROOT}\\src`)).toBeUndefined();
    expect(cache.get(`${ROOT}\\docs`)).toBeDefined();
    expect(cache.get(`${ROOT}\\old`)).toBeUndefined();
    expect(gitRefresh).toHaveBeenCalledWith(ROOT);
    expect(bumpFileTree).not.toHaveBeenCalled();
  });

  it("溢出或宿主停止监听时退回整树刷新", () => {
    dispatchFsWatchChange(payload({ overflow: true }));
    dispatchFsWatchChange(payload({ stopped: true }));
    expect(bumpFileTree).toHaveBeenCalledTimes(2);
    expect(notifyDiskChanged).toHaveBeenCalledTimes(2);
  });

  it("普通事件也通知磁盘同步（已打开的标签 / 预览按 stat 核对）", () => {
    dispatchFsWatchChange(payload({ dirs: [`${ROOT}\\src`] }));
    expect(notifyDiskChanged).toHaveBeenCalledWith(null, "fs-watch");
  });

  it("目录溢出时仍先按 changed_files 定向通知，再整树刷新", () => {
    const files = [`${ROOT}\\src\\a.ts`];
    dispatchFsWatchChange(payload({ overflow: true, changed_files: files }));
    expect(notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(notifyDiskChanged).toHaveBeenCalledWith(files, "fs-watch");
    expect(bumpFileTree).toHaveBeenCalledTimes(1);
  });

  it("changed_files_overflow 为真时按全量通知", () => {
    dispatchFsWatchChange(
      payload({ changed_files: [`${ROOT}\\src\\a.ts`], changed_files_overflow: true }),
    );
    expect(notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(notifyDiskChanged).toHaveBeenCalledWith(null, "fs-watch");
    expect(bumpFileTree).not.toHaveBeenCalled();
  });

  it("只有 changed_files 的批按路径通知，不重读文件树、不刷新 git", async () => {
    const { cache, hook } = mountTree("ws-a", ROOT);
    cache.set(`${ROOT}\\dist`, [entry(`${ROOT}\\dist\\x`)]);
    await flush();
    const files = [`${ROOT}\\dist\\index.html`];
    act(() => mocks.handler?.({ payload: payload({ changed_files: files }) }));
    expect(notifyDiskChanged).toHaveBeenCalledTimes(1);
    expect(notifyDiskChanged).toHaveBeenCalledWith(files, "fs-watch");
    expect(hook.result.current.reloadVersions).toEqual({});
    expect(cache.get(`${ROOT}\\dist`)).toBeDefined();
    expect(bumpFileTree).not.toHaveBeenCalled();
    expect(gitRefresh).not.toHaveBeenCalled();
  });

  it("空批次不通知磁盘同步", () => {
    dispatchFsWatchChange(payload({}));
    expect(notifyDiskChanged).not.toHaveBeenCalled();
    expect(bumpFileTree).not.toHaveBeenCalled();
    expect(gitRefresh).not.toHaveBeenCalled();
  });

  it("开关关闭时不订阅事件、不登记监听根", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_FS_WATCH_ENABLED]: FS_WATCH_PREF_OFF } });
    mountTree("ws-a", ROOT);
    await flush();
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("运行中关掉开关：退订并让宿主停止监听", async () => {
    mountTree("ws-a", ROOT);
    await flush();
    act(() =>
      useUiPreferences.setState({ values: { [PREF_KEY_FS_WATCH_ENABLED]: FS_WATCH_PREF_OFF } }),
    );
    await flush();
    await flush();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenLastCalledWith(CMD.FS_WATCH_TRACK_ROOTS, { roots: [] });
  });

  it("切换工作区：旧根退订、新根登记；卸载后全部退订", async () => {
    const { tree, hook } = mountTree("ws-a", ROOT);
    await flush();
    const next = "D:\\ws\\other";
    hook.rerender({ current: tree.view("ws-b"), path: next });
    await flush();
    expect(mocks.invoke).toHaveBeenLastCalledWith(CMD.FS_WATCH_TRACK_ROOTS, { roots: [next] });
    hook.unmount();
    await flush();
    await flush();
    expect(mocks.invoke).toHaveBeenLastCalledWith(CMD.FS_WATCH_TRACK_ROOTS, { roots: [] });
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("全局模式（没有激活项目）与不带缓存的外层面板都不监听", async () => {
    setActiveProject(null);
    mountTree("", ROOT);
    renderHook(() => useTreeReloadState(undefined, "D:\\composite"));
    await flush();
    expect(mocks.listen).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
