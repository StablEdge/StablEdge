import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DirChildrenCache } from "../../../features/workspace-cache";
import { useTreeRootWatch } from "../../../features/fs-watch";

export interface ExpansionCommand {
  mode: "expand" | "collapse";
  nonce: number;
}

export interface TreeReloadState {
  /** 按路径的刷新版本：自增即让对应目录节点重拉子项。 */
  reloadVersions: Record<string, number>;
  requestReload: (dir: string) => void;
  /** 路径已不存在（删除 / 改名 / 移走）：丢掉它在缓存里的子树与展开状态。 */
  forgetPaths: (paths: string[]) => void;
  expansionCommand: ExpansionCommand;
  expandAll: () => void;
  collapseAll: () => void;
}

/** 文件相对路径（agent 改动可能给相对路径）→ 所在目录的绝对路径。 */
export function parentDirectory(path: string, rootPath: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/");
  const absolute =
    normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)
      ? normalized
      : `${rootPath.replace(/\\/g, "/").replace(/\/+$/, "")}/${normalized.replace(/^\.?\//, "")}`;
  const separator = absolute.lastIndexOf("/");
  const parent = separator > 0 ? absolute.slice(0, separator) : rootPath;
  return rootPath.includes("\\") ? parent.replace(/\//g, "\\") : parent;
}

/**
 * 文件树的局部刷新与展开指令，并与按工作区的缓存保持同步：
 * - 目录被改动：先丢该目录的缓存（节点没挂载时，下次展开不会先闪出旧内容），再通知节点重拉；
 * - 删除 / 改名 / 移走：丢掉旧路径的整棵缓存子树；
 * - 全部收起：清掉该工作区记住的全部展开状态（包括没挂载的深层目录）。
 * - 文件监听（34-4）：带缓存的树（单项目根、联调组成员根）登记自己的根，外部改动只走上面两条。
 *   联调组外层面板不带缓存，不登记组的兼容路径；各成员分区各自登记。
 */
export function useTreeReloadState(
  cache: DirChildrenCache | undefined,
  rootPath: string | null,
  invalidation: { paths: string[]; nonce: number } | null = null,
): TreeReloadState {
  const [reloadVersions, setReloadVersions] = useState<Record<string, number>>({});
  const requestReload = useCallback(
    (dir: string) => {
      cache?.delete(dir);
      setReloadVersions((v) => ({ ...v, [dir]: (v[dir] ?? 0) + 1 }));
    },
    [cache],
  );
  const forgetPaths = useCallback(
    (paths: string[]) => {
      for (const path of paths) cache?.forgetSubtree(path);
    },
    [cache],
  );
  useTreeRootWatch(cache ? rootPath : null, { requestReload, forgetPaths });
  // 每个失效信号只处理一次：切工作区时 requestReload / rootPath 变了，不能把上一条信号重放到新工作区。
  const handledNonce = useRef(invalidation?.nonce ?? 0);
  useEffect(() => {
    if (!rootPath || !invalidation || invalidation.nonce === handledNonce.current) return;
    handledNonce.current = invalidation.nonce;
    for (const path of invalidation.paths) requestReload(parentDirectory(path, rootPath));
  }, [invalidation, requestReload, rootPath]);

  // 展开指令只对发出它的工作区有效：切走（含再切回）后新挂载的节点不再套用它，否则在 A 里
  // 点过「全部展开」，切到 B 会把 B 也整棵展开。换工作区时把指令降为收起：对新挂载、
  // 本来就收着的节点是空操作；按缓存恢复展开的节点挂载时已跳过当前指令。
  const [command, setCommand] = useState<
    { owner: DirChildrenCache | undefined } & ExpansionCommand
  >({ owner: cache, mode: "collapse", nonce: 0 });
  useEffect(() => {
    setCommand((prev) =>
      prev.owner === cache ? prev : { owner: cache, mode: "collapse", nonce: prev.nonce },
    );
  }, [cache]);
  const expansionCommand = useMemo<ExpansionCommand>(
    () =>
      command.owner === cache
        ? { mode: command.mode, nonce: command.nonce }
        : { mode: "collapse", nonce: command.nonce },
    [command, cache],
  );
  const expandAll = useCallback(
    () => setCommand((prev) => ({ owner: cache, mode: "expand", nonce: prev.nonce + 1 })),
    [cache],
  );
  const collapseAll = useCallback(() => {
    cache?.collapseAll();
    setCommand((prev) => ({ owner: cache, mode: "collapse", nonce: prev.nonce + 1 }));
  }, [cache]);

  return { reloadVersions, requestReload, forgetPaths, expansionCommand, expandAll, collapseAll };
}
