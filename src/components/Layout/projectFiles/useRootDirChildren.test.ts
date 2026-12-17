// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "../../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({
  invokeCmd,
  CommandError: { is: () => false },
}));

import {
  createWorkspaceTreeCache,
  type WorkspaceTreeCache,
} from "../../../features/workspace-cache";
import { useRootDirChildren } from "./useRootDirChildren";

const TEST_LIMITS = { maxWorkspaces: 4, maxNodesPerWorkspace: 100 };
const fileA: DirEntry = { name: "a.ts", path: "/a/a.ts", is_dir: false };
const fileB: DirEntry = { name: "b.ts", path: "/b/b.ts", is_dir: false };
const fileB2: DirEntry = { name: "b2.ts", path: "/b/b2.ts", is_dir: false };

interface Props {
  uuid: string | null;
  root: string | null;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function setup(cache: WorkspaceTreeCache, initial: Props) {
  return renderHook(
    ({ uuid, root }: Props) => {
      const state = useRootDirChildren(uuid, root, cache);
      return state;
    },
    { initialProps: initial },
  );
}

describe("useRootDirChildren", () => {
  let cache: WorkspaceTreeCache;
  beforeEach(() => {
    invokeCmd.mockReset();
    cache = createWorkspaceTreeCache(TEST_LIMITS);
  });

  it("切到无缓存项目时显示加载态，不沿用上一个项目的子项", async () => {
    invokeCmd.mockResolvedValueOnce([fileA]);
    const hook = setup(cache, { uuid: "ws-a", root: "/a" });
    await act(() => hook.result.current.reload());
    expect(hook.result.current.children).toEqual([fileA]);

    const pending = deferred<DirEntry[]>();
    invokeCmd.mockReturnValueOnce(pending.promise);
    hook.rerender({ uuid: "ws-b", root: "/b" });
    // 渲染期即不再给出旧项目子项（effect 还没跑也一样）。
    expect(hook.result.current.children).toBeNull();
    expect(hook.result.current.loading).toBe(true);

    let loading!: Promise<void>;
    act(() => {
      loading = hook.result.current.reload();
    });
    expect(hook.result.current.children).toBeNull();
    expect(hook.result.current.loading).toBe(true);
    await act(async () => {
      pending.resolve([fileB]);
      await loading;
    });
    expect(hook.result.current.children).toEqual([fileB]);
    expect(hook.result.current.loading).toBe(false);
  });

  it("切到有缓存的项目时立即显示缓存，再后台刷新", async () => {
    const cachedB = [fileB];
    cache.view("ws-b").set("/b", cachedB);
    invokeCmd.mockResolvedValueOnce([fileA]);
    const hook = setup(cache, { uuid: "ws-a", root: "/a" });
    await act(() => hook.result.current.reload());

    hook.rerender({ uuid: "ws-b", root: "/b" });
    expect(hook.result.current.children).toBe(cachedB);
    expect(hook.result.current.loading).toBe(false);

    const pending = deferred<DirEntry[]>();
    invokeCmd.mockReturnValueOnce(pending.promise);
    let loading!: Promise<void>;
    act(() => {
      loading = hook.result.current.reload();
    });
    expect(hook.result.current.children).toBe(cachedB);
    expect(hook.result.current.loading).toBe(false);
    await act(async () => {
      pending.resolve([fileB, fileB2]);
      await loading;
    });
    expect(hook.result.current.children).toEqual([fileB, fileB2]);
    expect(cache.view("ws-b").get("/b")).toEqual([fileB, fileB2]);
  });

  it("切换后才返回的旧项目请求被丢弃", async () => {
    const slowA = deferred<DirEntry[]>();
    invokeCmd.mockReturnValueOnce(slowA.promise);
    const hook = setup(cache, { uuid: "ws-a", root: "/a" });
    let loadingA!: Promise<void>;
    act(() => {
      loadingA = hook.result.current.reload();
    });

    invokeCmd.mockResolvedValueOnce([fileB]);
    hook.rerender({ uuid: "ws-b", root: "/b" });
    await act(() => hook.result.current.reload());
    expect(hook.result.current.children).toEqual([fileB]);

    await act(async () => {
      slowA.resolve([fileA]);
      await loadingA;
    });
    expect(hook.result.current.children).toEqual([fileB]);
    expect(hook.result.current.loading).toBe(false);
    expect(cache.view("ws-a").get("/a")).toBeUndefined();
  });

  it("同一项目内刷新不切加载态、内容不变时保留原数组", async () => {
    invokeCmd.mockResolvedValueOnce([fileA]);
    const hook = setup(cache, { uuid: "ws-a", root: "/a" });
    await act(() => hook.result.current.reload());
    const first = hook.result.current.children;

    const pending = deferred<DirEntry[]>();
    invokeCmd.mockReturnValueOnce(pending.promise);
    let loading!: Promise<void>;
    act(() => {
      loading = hook.result.current.reload();
    });
    expect(hook.result.current.loading).toBe(false);
    expect(hook.result.current.children).toBe(first);
    await act(async () => {
      pending.resolve([{ ...fileA }]);
      await loading;
    });
    expect(hook.result.current.children).toBe(first);
  });

  it("没有根目录时保持加载态且不发请求", async () => {
    const hook = setup(cache, { uuid: null, root: null });
    await act(() => hook.result.current.reload());
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(hook.result.current.children).toBeNull();
  });
});

describe("useRootDirChildren 按工作区隔离缓存", () => {
  it("两个工作区根路径相同时互不串用缓存", () => {
    const cache = createWorkspaceTreeCache(TEST_LIMITS);
    cache.view("ws-a").set("/same", [fileA]);
    const hook = setup(cache, { uuid: "ws-b", root: "/same" });
    expect(hook.result.current.children).toBeNull();
    expect(hook.result.current.loading).toBe(true);
    hook.rerender({ uuid: "ws-a", root: "/same" });
    expect(hook.result.current.children).toEqual([fileA]);
  });
});
