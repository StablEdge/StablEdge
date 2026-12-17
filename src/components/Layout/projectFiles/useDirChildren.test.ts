// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DirEntry } from "../../../generated/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({
  invokeCmd,
  CommandError: { is: () => false },
}));

import { useDirChildren } from "./useDirChildren";
import { createWorkspaceTreeCache } from "../../../features/workspace-cache";

const a: DirEntry = { name: "a.ts", path: "/p/a.ts", is_dir: false };
const b: DirEntry = { name: "b", path: "/p/b", is_dir: true };

describe("useDirChildren", () => {
  beforeEach(() => invokeCmd.mockReset());

  it("后台刷新内容未变时保留原数组且不切 loading", async () => {
    invokeCmd.mockResolvedValueOnce([a, b]);
    const { result } = renderHook(() => useDirChildren());
    await act(() => result.current.load("/p"));
    const first = result.current.children;
    expect(first).toEqual([a, b]);

    let resolve!: (v: DirEntry[]) => void;
    invokeCmd.mockReturnValueOnce(new Promise<DirEntry[]>((r) => (resolve = r)));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.load("/p");
    });
    expect(result.current.loading).toBe(false);
    await act(async () => {
      resolve([{ ...a }, { ...b }]);
      await pending;
    });
    expect(result.current.children).toBe(first);
  });

  it("内容变化或换目录时照常更新", async () => {
    invokeCmd.mockResolvedValueOnce([a]);
    const { result } = renderHook(() => useDirChildren());
    await act(() => result.current.load("/p"));
    const first = result.current.children;

    invokeCmd.mockResolvedValueOnce([a, b]);
    await act(() => result.current.load("/p"));
    expect(result.current.children).not.toBe(first);
    expect(result.current.children).toEqual([a, b]);

    let resolve!: (v: DirEntry[]) => void;
    invokeCmd.mockReturnValueOnce(new Promise<DirEntry[]>((r) => (resolve = r)));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.load("/q");
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      resolve([]);
      await pending;
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.children).toEqual([]);
  });

  it("有缓存时首帧就显示，校准按差异合并并同步写回缓存", async () => {
    const tree = createWorkspaceTreeCache({ maxWorkspaces: 2, maxNodesPerWorkspace: 100 });
    const cache = tree.view("ws");
    const old: DirEntry = { name: "old.ts", path: "/p/old.ts", is_dir: false };
    cache.set("/p", [a, b, old]);
    cache.set("/p/b", [{ name: "x", path: "/p/b/x", is_dir: false }]);
    cache.setExpanded("/p/b", true);
    const { result } = renderHook(() => useDirChildren(cache, "/p"));
    const first = result.current.children;
    expect(first).toEqual([a, b, old]);
    expect(result.current.loading).toBe(false);

    const renamed: DirEntry = { name: "new.ts", path: "/p/new.ts", is_dir: false };
    const added: DirEntry = { name: "c.md", path: "/p/c.md", is_dir: false };
    invokeCmd.mockResolvedValueOnce([{ ...a }, renamed, added]);
    await act(() => result.current.load("/p"));
    const next = result.current.children ?? [];
    expect(next.map((entry) => entry.path)).toEqual(["/p/a.ts", "/p/new.ts", "/p/c.md"]);
    // 没变的条目沿用原对象，树节点不会重挂。
    expect(next[0]).toBe(a);
    expect(cache.get("/p")).toBe(next);
    // 被删掉的目录：它的子项与展开状态一并从缓存里丢掉。
    expect(cache.get("/p/b")).toBeUndefined();
    expect(cache.isExpanded("/p/b")).toBe(false);
  });

  it("reset 同时丢掉该目录的缓存", async () => {
    const cache = createWorkspaceTreeCache({ maxWorkspaces: 2, maxNodesPerWorkspace: 100 }).view(
      "ws",
    );
    invokeCmd.mockResolvedValueOnce([a]);
    const { result } = renderHook(() => useDirChildren(cache));
    await act(() => result.current.load("/p"));
    expect(cache.get("/p")).toEqual([a]);
    act(() => result.current.reset());
    expect(cache.get("/p")).toBeUndefined();
    expect(result.current.children).toBeNull();
  });
});
