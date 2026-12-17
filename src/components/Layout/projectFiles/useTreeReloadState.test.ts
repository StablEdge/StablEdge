// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createWorkspaceTreeCache, type DirChildrenCache } from "../../../features/workspace-cache";
import { parentDirectory, useTreeReloadState } from "./useTreeReloadState";

const LIMITS = { maxWorkspaces: 4, maxNodesPerWorkspace: 100 };
const entry = { name: "x", path: "/p/src/x", is_dir: false };

interface Props {
  cache: DirChildrenCache;
  invalidation: { paths: string[]; nonce: number } | null;
}

function setup(cache: DirChildrenCache) {
  return renderHook(
    ({ cache: current, invalidation }: Props) => useTreeReloadState(current, "/p", invalidation),
    { initialProps: { cache, invalidation: null } as Props },
  );
}

describe("useTreeReloadState", () => {
  it("局部刷新（新建 / 粘贴）先丢该目录缓存再通知节点重拉", () => {
    const cache = createWorkspaceTreeCache(LIMITS).view("ws");
    cache.set("/p/src", [entry]);
    const hook = setup(cache);
    act(() => hook.result.current.requestReload("/p/src"));
    expect(cache.get("/p/src")).toBeUndefined();
    expect(hook.result.current.reloadVersions["/p/src"]).toBe(1);
  });

  it("删除 / 改名：丢掉旧路径的整棵缓存子树与展开状态", () => {
    const cache = createWorkspaceTreeCache(LIMITS).view("ws");
    cache.set("/p/src", [entry]);
    cache.setExpanded("/p/src", true);
    const hook = setup(cache);
    act(() => hook.result.current.forgetPaths(["/p/src"]));
    expect(cache.get("/p/src")).toBeUndefined();
    expect(cache.isExpanded("/p/src")).toBe(false);
  });

  it("全部收起清掉记住的展开状态；切到别的工作区后展开指令不再生效", () => {
    const tree = createWorkspaceTreeCache(LIMITS);
    const a = tree.view("a");
    a.setExpanded("/p/deep", true);
    const hook = setup(a);
    act(() => hook.result.current.collapseAll());
    expect(a.isExpanded("/p/deep")).toBe(false);
    act(() => hook.result.current.expandAll());
    expect(hook.result.current.expansionCommand.mode).toBe("expand");
    hook.rerender({ cache: tree.view("b"), invalidation: null });
    expect(hook.result.current.expansionCommand.mode).toBe("collapse");
  });

  it("文件失效信号只处理一次，切换工作区时不重放", () => {
    const tree = createWorkspaceTreeCache(LIMITS);
    const hook = setup(tree.view("a"));
    const invalidation = { paths: ["src/x"], nonce: 1 };
    hook.rerender({ cache: tree.view("a"), invalidation });
    expect(hook.result.current.reloadVersions["/p/src"]).toBe(1);
    hook.rerender({ cache: tree.view("b"), invalidation });
    expect(hook.result.current.reloadVersions["/p/src"]).toBe(1);
  });

  it("parentDirectory 支持相对路径与 Windows 分隔符", () => {
    expect(parentDirectory("src/a.ts", "/p")).toBe("/p/src");
    expect(parentDirectory("D:\\p\\src\\a.ts", "D:\\p")).toBe("D:\\p\\src");
  });
});
