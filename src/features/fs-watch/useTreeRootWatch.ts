import { useEffect, useRef } from "react";
import { watchTreeRoot, type TreeRootChange } from "./fsWatchTracker";

export interface TreeRootWatchHandlers {
  /** 目录子项变了：丢该目录缓存并让节点重读（折叠的节点只置空，下次展开再读）。 */
  requestReload: (dir: string) => void;
  /** 路径已不存在：丢掉它在缓存里的整棵子树与展开状态。 */
  forgetPaths: (paths: string[]) => void;
}

/**
 * 文件树挂着 `rootPath` 期间登记文件监听，收到变化只刷新受影响目录。
 * `rootPath` 为 null（联调组的外层面板、没有根）时不登记；根变化或卸载即注销。
 */
export function useTreeRootWatch(rootPath: string | null, handlers: TreeRootWatchHandlers): void {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    if (!rootPath) return;
    return watchTreeRoot(rootPath, (change: TreeRootChange) => {
      const { requestReload, forgetPaths } = handlersRef.current;
      if (change.removed.length > 0) forgetPaths(change.removed);
      for (const dir of change.dirs) requestReload(dir);
    });
  }, [rootPath]);
}
