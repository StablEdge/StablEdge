/**
 * 跨对话待审改动查找止血：只在本文件相关的变化时重查；查找结果按 key 缓存（有效期内不重发、
 * 到期补查、结果不变不写 store）；保留 / 撤销后相关 key 失效重查。
 * 含必需回归：编辑器标签照样能看到别的对话对同一文件的待审改动。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreApi, UseBoundStore } from "zustand";
import type { EditChange, EditChangeOwner } from "../../../generated/commands";

/** git store 桩：本文件所在仓库与别的仓库各自一个快照代次。 */
interface MockGit {
  version: number;
  repoVersion: number;
  otherRepoVersion: number;
  snapshotForPath: (path: string | null | undefined) => { version: number } | null;
}

const h = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  ids: {
    path: "D:/ws/a.ts",
    pathVariant: "d:\\ws\\a.ts",
    otherFile: "D:/ws/b.ts",
    repoPrefix: "D:/ws/",
    /** 不在任何成员根下的文件：git store 给不出快照。 */
    loosePath: "E:/loose/a.ts",
    loosePrefix: "E:/loose/",
    workspace: "ws",
    current: "t-current",
    other: "t-other",
    unrelated: "t-unrelated",
    otherTitle: "另一个",
  },
}));

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: h.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return {
    useChatStore: create(() => ({
      threads: [
        { id: h.ids.current, title: "当前", workspaceUuid: h.ids.workspace },
        { id: h.ids.other, title: h.ids.otherTitle, workspaceUuid: h.ids.workspace },
      ],
    })),
  };
});
vi.mock("../../../stores/workspaceStore", async () => {
  const { create } = await import("zustand");
  return { useWorkspaceStore: create(() => ({ state: null })) };
});
vi.mock("../../../stores/gitStore", async () => {
  const { create } = await import("zustand");
  return {
    isNewFileChangeKind: () => false,
    useGitStore: create<MockGit>()((_set, get) => ({
      version: 1,
      repoVersion: 1,
      otherRepoVersion: 1,
      snapshotForPath: (path) => {
        if (!path || path.startsWith(h.ids.loosePrefix)) return null;
        const inRepo = path.startsWith(h.ids.repoPrefix);
        return { version: inRepo ? get().repoVersion : get().otherRepoVersion };
      },
    })),
  };
});

import { useEditChangesStore, resetEditChangesRefresh } from "../../../stores/editChangesStore";
import { useGitStore as gitStoreModule } from "../../../stores/gitStore";
import { EDIT_ORIGIN, PENDING_LOOKUP_TTL_MS } from "./constants";
import {
  invalidatePendingEditOwners,
  pendingEditKey,
  resetPendingEditOwnersForTest,
  usePendingEditOwnersStore,
} from "./pendingEditOwnersStore";
import { usePendingEditTarget } from "./usePendingEditTarget";

const useGitStore = gitStoreModule as unknown as UseBoundStore<StoreApi<MockGit>>;
const FIND = "edit_changes_find_by_path";
const { path: PATH, workspace: WS, current: CURRENT, other: OTHER, unrelated: UNRELATED } = h.ids;
const realLookup = usePendingEditOwnersStore.getState().lookup;

function change(path: string, added = 1): EditChange {
  return {
    path,
    kind: "modified",
    added,
    removed: 0,
    churnAdded: added,
    churnRemoved: 0,
    binary: false,
  };
}

function owner(threadId: string): EditChangeOwner {
  return { threadId, parentThreadId: null, title: null, change: change(PATH), updatedAt: 1 };
}

/** 宿主按路径给出归属；改动列表类命令给空列表。 */
function hostOwners(byPath: (path: string) => EditChangeOwner[]) {
  h.invokeCmd.mockImplementation(async (cmd: string, args?: { path?: string }) =>
    cmd === FIND ? byPath(args?.path ?? "") : [],
  );
}

function findCalls(): number {
  return h.invokeCmd.mock.calls.filter((call) => call[0] === FIND).length;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPendingEditOwnersForTest();
  resetEditChangesRefresh();
  usePendingEditOwnersStore.setState({ lookup: realLookup });
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
  useGitStore.setState({ version: 1, repoVersion: 1, otherRepoVersion: 1 });
  hostOwners(() => []);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePendingEditTarget 只在本文件相关的变化时重查", () => {
  it("全局 changesByThread 与 git 代次的无关变化不触发查找", () => {
    const lookup = vi.fn().mockResolvedValue(undefined);
    usePendingEditOwnersStore.setState({ lookup });
    renderHook(() => usePendingEditTarget(PATH, CURRENT));
    expect(lookup).toHaveBeenCalledTimes(1);

    act(() => {
      useEditChangesStore.setState({ changesByThread: { [UNRELATED]: [change(h.ids.otherFile)] } });
    });
    act(() => {
      useGitStore.setState((s) => ({
        version: s.version + 1,
        otherRepoVersion: s.otherRepoVersion + 1,
      }));
    });
    act(() => {
      useEditChangesStore.setState({
        changesByThread: { [UNRELATED]: [change(h.ids.otherFile, 2)], [OTHER]: [] },
      });
    });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("本文件在别的对话里出现 / 版本变化、本文件所在仓库快照刷新时重查", () => {
    const lookup = vi.fn().mockResolvedValue(undefined);
    usePendingEditOwnersStore.setState({ lookup });
    renderHook(() => usePendingEditTarget(PATH, CURRENT));
    expect(lookup).toHaveBeenCalledTimes(1);

    // 写法不同（反斜杠、小写盘符）也算同一文件。
    act(() => {
      useEditChangesStore.setState({ changesByThread: { [OTHER]: [change(h.ids.pathVariant)] } });
    });
    expect(lookup).toHaveBeenCalledTimes(2);
    // 新数组、同样内容：签名不变，不重查。
    act(() => {
      useEditChangesStore.setState({ changesByThread: { [OTHER]: [change(h.ids.pathVariant)] } });
    });
    expect(lookup).toHaveBeenCalledTimes(2);
    act(() => {
      useEditChangesStore.setState({ changesByThread: { [OTHER]: [change(PATH, 3)] } });
    });
    expect(lookup).toHaveBeenCalledTimes(3);
    act(() => {
      useGitStore.setState((s) => ({ repoVersion: s.repoVersion + 1 }));
    });
    expect(lookup).toHaveBeenCalledTimes(4);
  });

  it("切换文件照常查", () => {
    const lookup = vi.fn().mockResolvedValue(undefined);
    usePendingEditOwnersStore.setState({ lookup });
    const { rerender } = renderHook(({ path }) => usePendingEditTarget(path, CURRENT), {
      initialProps: { path: PATH },
    });
    rerender({ path: h.ids.otherFile });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenLastCalledWith(WS, h.ids.otherFile);
  });
});

describe("pendingEditOwnersStore 缓存", () => {
  it("有效期内同 key 不重发，期内被触发过的到期补查一次，过期后再查照常发", async () => {
    vi.useFakeTimers();
    const { lookup } = usePendingEditOwnersStore.getState();
    await lookup(WS, PATH);
    await lookup(WS, h.ids.pathVariant);
    expect(findCalls()).toBe(1);

    await advance(PENDING_LOOKUP_TTL_MS - 1);
    expect(findCalls()).toBe(1);
    await advance(1);
    expect(findCalls()).toBe(2);

    await advance(PENDING_LOOKUP_TTL_MS);
    expect(findCalls()).toBe(2);
    await lookup(WS, PATH);
    expect(findCalls()).toBe(3);
  });

  it("结果与上次相同不写 store，变了才写", async () => {
    vi.useFakeTimers();
    let sets = 0;
    const unsubscribe = usePendingEditOwnersStore.subscribe(() => {
      sets += 1;
    });
    hostOwners(() => [owner(OTHER)]);
    const { lookup } = usePendingEditOwnersStore.getState();
    await lookup(WS, PATH);
    expect(sets).toBe(1);

    await advance(PENDING_LOOKUP_TTL_MS);
    await lookup(WS, PATH);
    expect(findCalls()).toBe(2);
    expect(sets).toBe(1);

    hostOwners(() => []);
    await advance(PENDING_LOOKUP_TTL_MS);
    await lookup(WS, PATH);
    expect(sets).toBe(2);
    unsubscribe();
  });

  it("保留 / 撤销后归属含该对话的 key 立即失效重查，无关对话不动", async () => {
    hostOwners((path) => (path === PATH ? [owner(OTHER)] : [owner(UNRELATED)]));
    const { lookup } = usePendingEditOwnersStore.getState();
    await lookup(WS, PATH);
    await lookup(WS, h.ids.otherFile);
    expect(findCalls()).toBe(2);

    invalidatePendingEditOwners(CURRENT);
    expect(findCalls()).toBe(2);
    invalidatePendingEditOwners(OTHER, [h.ids.otherFile]);
    expect(findCalls()).toBe(2);

    hostOwners(() => []);
    await useEditChangesStore.getState().keep(OTHER, [PATH]);
    expect(findCalls()).toBe(3);
    expect(h.invokeCmd).toHaveBeenCalledWith("edit_changes_list", { threadId: OTHER });
    await vi.waitFor(() =>
      expect(usePendingEditOwnersStore.getState().byKey[pendingEditKey(WS, PATH)]?.owners).toEqual(
        [],
      ),
    );
  });
});

describe("回归：编辑器标签照样能看到别的对话对同一文件的待审改动", () => {
  it("打开时别的对话已有改动：直接显示归属", async () => {
    hostOwners(() => [owner(OTHER)]);
    const { result } = renderHook(() => usePendingEditTarget(PATH, CURRENT));
    await vi.waitFor(() => expect(result.current.origin).toBe(EDIT_ORIGIN.OTHER));
    expect(result.current.threadId).toBe(OTHER);
    expect(result.current.ownerLabel).toBe(h.ids.otherTitle);
  });

  it("打开之后别的对话才改它（已加载 / 未加载两种）：最迟一个有效期内出现提示", async () => {
    vi.useFakeTimers();
    let owners: EditChangeOwner[] = [];
    hostOwners(() => owners);
    const { result } = renderHook(() => usePendingEditTarget(PATH, CURRENT));
    await advance(0);
    expect(result.current.origin).toBe(EDIT_ORIGIN.NONE);
    expect(result.current.loading).toBe(false);

    // 别的对话（已加载改动列表）开始改这个文件。
    owners = [owner(OTHER)];
    act(() => {
      useEditChangesStore.setState({ changesByThread: { [OTHER]: [change(PATH)] } });
    });
    await advance(PENDING_LOOKUP_TTL_MS);
    expect(result.current.origin).toBe(EDIT_ORIGIN.OTHER);
    expect(result.current.threadId).toBe(OTHER);

    // 改动列表没加载的对话：靠本文件所在仓库的快照刷新发现。
    owners = [owner(UNRELATED), owner(OTHER)];
    act(() => {
      useGitStore.setState((s) => ({ repoVersion: s.repoVersion + 1 }));
    });
    await advance(PENDING_LOOKUP_TTL_MS);
    expect(result.current.threadId).toBe(UNRELATED);
  });
});

describe("回归：git 快照与重查", () => {
  it("文件没有 git 快照：全局 git 代次变化后，最迟一个有效期内重查并显示别的对话的归属", async () => {
    vi.useFakeTimers();
    let owners: EditChangeOwner[] = [];
    hostOwners(() => owners);
    const { result } = renderHook(() => usePendingEditTarget(h.ids.loosePath, CURRENT));
    await advance(0);
    expect(findCalls()).toBe(1);
    expect(result.current.origin).toBe(EDIT_ORIGIN.NONE);

    // 后台对话（改动列表没加载）写了这个文件，只有全局 git 刷新能带出来。
    owners = [owner(OTHER)];
    act(() => {
      useGitStore.setState((s) => ({ version: s.version + 1 }));
    });
    await advance(PENDING_LOOKUP_TTL_MS);
    expect(findCalls()).toBe(2);
    expect(result.current.origin).toBe(EDIT_ORIGIN.OTHER);
    expect(result.current.threadId).toBe(OTHER);
  });

  it("文件有 git 快照：别的仓库与全局代次变化不触发重查", async () => {
    vi.useFakeTimers();
    renderHook(() => usePendingEditTarget(PATH, CURRENT));
    await advance(0);
    expect(findCalls()).toBe(1);

    act(() => {
      useGitStore.setState((s) => ({
        version: s.version + 1,
        otherRepoVersion: s.otherRepoVersion + 1,
      }));
    });
    await advance(PENDING_LOOKUP_TTL_MS * 2);
    expect(findCalls()).toBe(1);
  });
});
