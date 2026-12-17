import type { DirEntry } from "../../generated/commands";
import {
  TREE_CACHE_MAX_NODES_PER_WORKSPACE,
  TREE_CACHE_MAX_WORKSPACES,
  WORKSPACE_CACHE_GLOBAL_KEY,
} from "./constants";
import { LruMap } from "./lruMap";

/**
 * 绑定到某个工作区的文件树缓存视图：目录子项与展开状态都按绝对路径存取。
 * 文件树节点只拿到视图，不会读写到别的工作区。
 */
export interface DirChildrenCache {
  get(path: string): DirEntry[] | undefined;
  set(path: string, entries: DirEntry[]): void;
  /** 只丢该目录自己的子项（目录被改动但当前折叠，下次展开要重读）。 */
  delete(path: string): void;
  /** 路径已不存在（删除 / 改名 / 文件与目录互换）：连同其下所有目录的子项和展开状态一起丢。 */
  forgetSubtree(path: string): void;
  isExpanded(path: string): boolean;
  setExpanded(path: string, expanded: boolean): void;
  /** 「全部收起」：清掉该工作区记住的全部展开状态。 */
  collapseAll(): void;
}

export interface WorkspaceTreeCacheLimits {
  maxWorkspaces: number;
  maxNodesPerWorkspace: number;
}

export interface WorkspaceTreeCache {
  view(workspaceUuid: string | null): DirChildrenCache;
  forgetWorkspace(workspaceUuid: string): void;
  /** 只保留仍存在的工作区（全局模式的缓存始终保留）。 */
  retainWorkspaces(workspaceUuids: ReadonlySet<string>): void;
  clear(): void;
  /** 从最久未用到最近使用的工作区键（测试与诊断用）。 */
  workspaceKeys(): string[];
  /** 某工作区当前缓存的节点数（各目录子项条数之和）。 */
  nodeCount(workspaceUuid: string | null): number;
}

interface WorkspaceTree {
  /** 目录绝对路径 → 子项；容量不在这里限，按节点总数淘汰。 */
  dirs: LruMap<string, DirEntry[]>;
  nodes: number;
  expanded: Set<string>;
}

function workspaceKey(workspaceUuid: string | null): string {
  return workspaceUuid ?? WORKSPACE_CACHE_GLOBAL_KEY;
}

function isSameOrInside(path: string, root: string): boolean {
  if (path === root) return true;
  const base = root.replace(/[\\/]+$/, "");
  if (!path.startsWith(base)) return false;
  const next = path.charAt(base.length);
  return next === "/" || next === "\\";
}

function createTree(): WorkspaceTree {
  return { dirs: new LruMap(Number.POSITIVE_INFINITY), nodes: 0, expanded: new Set() };
}

function setDir(tree: WorkspaceTree, path: string, entries: DirEntry[], maxNodes: number): void {
  tree.nodes += entries.length - (tree.dirs.peek(path)?.length ?? 0);
  tree.dirs.set(path, entries);
  // 刚写入的目录排在最后，至少保留它一个，超大目录也能显示缓存。
  while (tree.nodes > maxNodes && tree.dirs.size > 1) {
    const oldest = tree.dirs.oldest();
    if (oldest === undefined) break;
    tree.nodes -= tree.dirs.peek(oldest)?.length ?? 0;
    tree.dirs.delete(oldest);
  }
}

function deleteDir(tree: WorkspaceTree, path: string): void {
  tree.nodes -= tree.dirs.peek(path)?.length ?? 0;
  tree.dirs.delete(path);
}

export function createWorkspaceTreeCache(limits: WorkspaceTreeCacheLimits): WorkspaceTreeCache {
  const trees = new LruMap<string, WorkspaceTree>(limits.maxWorkspaces);
  const views = new Map<string, DirChildrenCache>();

  /** 读：命中才算一次使用；写：没有就建，建出来的也算最近使用。 */
  const read = (key: string) => trees.get(key);
  const write = (key: string) => {
    const existing = trees.get(key);
    if (existing) return existing;
    const created = createTree();
    trees.set(key, created);
    return created;
  };

  const buildView = (key: string): DirChildrenCache => ({
    get: (path) => read(key)?.dirs.get(path),
    set: (path, entries) => setDir(write(key), path, entries, limits.maxNodesPerWorkspace),
    delete: (path) => {
      const tree = read(key);
      if (tree) deleteDir(tree, path);
    },
    forgetSubtree: (path) => {
      const tree = read(key);
      if (!tree) return;
      for (const dir of tree.dirs.keys()) {
        if (isSameOrInside(dir, path)) deleteDir(tree, dir);
      }
      for (const dir of [...tree.expanded]) {
        if (isSameOrInside(dir, path)) tree.expanded.delete(dir);
      }
    },
    isExpanded: (path) => read(key)?.expanded.has(path) ?? false,
    setExpanded: (path, expanded) => {
      if (expanded) write(key).expanded.add(path);
      else read(key)?.expanded.delete(path);
    },
    collapseAll: () => read(key)?.expanded.clear(),
  });

  return {
    view: (workspaceUuid) => {
      const key = workspaceKey(workspaceUuid);
      let view = views.get(key);
      if (!view) {
        view = buildView(key);
        views.set(key, view);
      }
      return view;
    },
    forgetWorkspace: (workspaceUuid) => trees.delete(workspaceKey(workspaceUuid)),
    retainWorkspaces: (workspaceUuids) => {
      for (const key of trees.keys()) {
        if (key !== WORKSPACE_CACHE_GLOBAL_KEY && !workspaceUuids.has(key)) trees.delete(key);
      }
    },
    clear: () => trees.clear(),
    workspaceKeys: () => trees.keys(),
    nodeCount: (workspaceUuid) => trees.peek(workspaceKey(workspaceUuid))?.nodes ?? 0,
  };
}

/** 本窗口共用的文件树缓存：只在内存里，不落盘；登出 / 切换账号时清空。 */
export const workspaceTreeCache: WorkspaceTreeCache = createWorkspaceTreeCache({
  maxWorkspaces: TREE_CACHE_MAX_WORKSPACES,
  maxNodesPerWorkspace: TREE_CACHE_MAX_NODES_PER_WORKSPACE,
});
