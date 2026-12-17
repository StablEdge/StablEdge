import { describe, expect, it } from "vitest";
import type { DirEntry } from "../../generated/commands";
import type { MemberGitSnapshot } from "../../stores/gitStatusSnapshot";
import { LruMap } from "./lruMap";
import { mergeDirEntries } from "./mergeDirEntries";
import { createWorkspaceTreeCache } from "./workspaceTreeCache";
import { createGitSnapshotCache } from "./gitSnapshotCache";

const file = (path: string): DirEntry => ({
  name: path.split("/").pop() ?? path,
  path,
  is_dir: false,
});
const dir = (path: string): DirEntry => ({
  name: path.split("/").pop() ?? path,
  path,
  is_dir: true,
});

describe("LruMap", () => {
  it("超限时淘汰最久未用的键，读取会刷新新旧顺序", () => {
    const lru = new LruMap<string, number>(2);
    lru.set("a", 1);
    lru.set("b", 2);
    expect(lru.get("a")).toBe(1);
    lru.set("c", 3);
    expect(lru.peek("b")).toBeUndefined();
    expect(lru.keys()).toEqual(["a", "c"]);
  });
});

describe("workspaceTreeCache", () => {
  const limits = { maxWorkspaces: 2, maxNodesPerWorkspace: 3 };

  it("工作区按 LRU 淘汰：切回过的工作区留下，最久没用的被淘汰", () => {
    const cache = createWorkspaceTreeCache(limits);
    cache.view("a").set("/a", [file("/a/x")]);
    cache.view("b").set("/b", [file("/b/x")]);
    expect(cache.view("a").get("/a")).toHaveLength(1);
    cache.view("c").set("/c", [file("/c/x")]);
    expect(cache.workspaceKeys()).toEqual(["a", "c"]);
    expect(cache.view("b").get("/b")).toBeUndefined();
  });

  it("单个工作区超出节点上限时淘汰最久未用的目录，刚写入的目录保留", () => {
    const cache = createWorkspaceTreeCache(limits);
    const view = cache.view("a");
    view.set("/a", [file("/a/1"), file("/a/2")]);
    view.set("/a/d", [file("/a/d/1")]);
    expect(cache.nodeCount("a")).toBe(3);
    view.set("/a/e", [file("/a/e/1")]);
    expect(view.get("/a")).toBeUndefined();
    expect(cache.nodeCount("a")).toBe(2);
    view.set("/big", [file("/big/1"), file("/big/2"), file("/big/3"), file("/big/4")]);
    expect(view.get("/big")).toHaveLength(4);
  });

  it("工作区之间互相隔离，同一路径不串用", () => {
    const cache = createWorkspaceTreeCache(limits);
    cache.view("a").set("/same", [file("/same/a")]);
    cache.view("a").setExpanded("/same/sub", true);
    expect(cache.view("b").get("/same")).toBeUndefined();
    expect(cache.view("b").isExpanded("/same/sub")).toBe(false);
  });

  it("forgetSubtree 丢掉路径及其下所有目录的子项与展开状态，不碰同名前缀的兄弟", () => {
    const cache = createWorkspaceTreeCache({ maxWorkspaces: 2, maxNodesPerWorkspace: 100 });
    const view = cache.view("a");
    view.set("/p/src", [dir("/p/src/lib")]);
    view.set("/p/src/lib", [file("/p/src/lib/x")]);
    view.set("/p/src2", [file("/p/src2/y")]);
    view.setExpanded("/p/src", true);
    view.setExpanded("/p/src/lib", true);
    view.setExpanded("/p/src2", true);
    view.forgetSubtree("/p/src");
    expect(view.get("/p/src")).toBeUndefined();
    expect(view.get("/p/src/lib")).toBeUndefined();
    expect(view.isExpanded("/p/src/lib")).toBe(false);
    expect(view.get("/p/src2")).toHaveLength(1);
    expect(view.isExpanded("/p/src2")).toBe(true);
  });

  it("移除工作区、只保留现存工作区、清空", () => {
    const cache = createWorkspaceTreeCache({ maxWorkspaces: 4, maxNodesPerWorkspace: 100 });
    cache.view("a").set("/a", []);
    cache.view("b").set("/b", []);
    cache.view(null).set("/home", []);
    cache.forgetWorkspace("a");
    expect(cache.workspaceKeys()).toEqual(["b", ""]);
    cache.retainWorkspaces(new Set());
    expect(cache.workspaceKeys()).toEqual([""]);
    cache.clear();
    expect(cache.workspaceKeys()).toEqual([]);
  });

  it("全部收起清掉该工作区记住的展开状态", () => {
    const cache = createWorkspaceTreeCache(limits);
    cache.view("a").setExpanded("/a/x", true);
    cache.view("a").collapseAll();
    expect(cache.view("a").isExpanded("/a/x")).toBe(false);
  });
});

describe("mergeDirEntries", () => {
  it("内容没变时返回原数组", () => {
    const prev = [file("/p/a"), dir("/p/b")];
    const merged = mergeDirEntries(prev, [{ ...prev[0] }, { ...prev[1] }]);
    expect(merged.changed).toBe(false);
    expect(merged.entries).toBe(prev);
  });

  it("新增、删除、改名：没变的条目沿用旧对象，消失的路径报告出来", () => {
    const keep = file("/p/keep");
    const gone = dir("/p/gone");
    const old = file("/p/old.ts");
    const merged = mergeDirEntries(
      [keep, gone, old],
      [{ ...keep }, file("/p/new.ts"), file("/p/added")],
    );
    expect(merged.changed).toBe(true);
    expect(merged.entries[0]).toBe(keep);
    expect(merged.entries.map((entry) => entry.path)).toEqual(["/p/keep", "/p/new.ts", "/p/added"]);
    expect(merged.removed).toEqual(["/p/gone", "/p/old.ts"]);
  });

  it("文件与目录互换视为旧条目消失", () => {
    const merged = mergeDirEntries([file("/p/x")], [dir("/p/x")]);
    expect(merged.removed).toEqual(["/p/x"]);
    expect(merged.entries[0].is_dir).toBe(true);
  });
});

describe("gitSnapshotCache", () => {
  const snapshot = { memberRoot: "/a" } as MemberGitSnapshot;

  it("按工作区 LRU 淘汰", () => {
    const cache = createGitSnapshotCache(2);
    for (const key of ["a", "b", "c"]) {
      cache.save(key, {
        signature: `project:${key}`,
        byMember: { "/a": snapshot },
        lastRoot: "/a",
      });
    }
    expect(cache.keys()).toEqual(["b", "c"]);
    expect(cache.restore("a", "project:a")).toBeNull();
  });

  it("签名对不上只作废这一份", () => {
    const cache = createGitSnapshotCache(4);
    cache.save("a", { signature: "project:a", byMember: { "/a": snapshot }, lastRoot: "/a" });
    cache.save("b", { signature: "project:b", byMember: { "/a": snapshot }, lastRoot: "/a" });
    expect(cache.restore("a", "composite:a")).toBeNull();
    expect(cache.keys()).toEqual(["b"]);
    expect(cache.restore("b", "project:b")?.lastRoot).toBe("/a");
  });

  it("空快照不占位，retain 只留现存工作区", () => {
    const cache = createGitSnapshotCache(4);
    cache.save("a", { signature: "project:a", byMember: {}, lastRoot: null });
    expect(cache.keys()).toEqual([]);
    cache.save("b", { signature: "project:b", byMember: { "/a": snapshot }, lastRoot: "/a" });
    cache.retain(new Set(["x"]));
    expect(cache.keys()).toEqual([]);
  });
});
