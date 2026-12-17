import { useCallback, useRef, useState } from "react";
import { invokeCmd, CommandError } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { logger } from "../../../platform/log";
import type { DirEntry } from "../../../generated/commands";
import { tWorkspace } from "../../../i18n/t";
import { type DirChildrenCache, mergeDirEntries } from "../../../features/workspace-cache";

/**
 * 单层目录子项的懒加载状态。
 *
 * `load(path, key?)` 调用 `fs_list_dir` 拉取直接子项；失败时把 `children` 置为空数组
 * 并设置 `error`，保证调用方不会因 `null` 一直 loading。面板根目录与文件夹节点
 * 共用此 hook，避免重复加载逻辑。`key` 是数据归属标识（默认等于 `path`），`children`
 * 属于哪个 key 由返回值 `key` 标明；缓存按 `path` 存取（缓存本身已按工作区隔离）。
 *
 * 同一 key 再次 `load` 视为后台校准：不切 loading，结果按差异合并（没变的条目保留原对象，
 * 整体没变时保留原数组），避免整树重渲、闪烁和滚动跳动。校准发现消失的条目时，把它在
 * 缓存里的子树（子项与展开状态）一并丢掉。
 *
 * 换 key 时立即丢弃旧子项：有缓存先显示缓存，否则回到 loading；每次请求带代次号，
 * 只有最新一次请求的结果才会落地，切换后才返回的旧请求直接丢弃。
 *
 * `initialPath`：挂载时就展开的目录（切回工作区时记住的展开态）首帧直接显示缓存。
 */
export function useDirChildren(cache?: DirChildrenCache, initialPath?: string) {
  const [initial] = useState(() => {
    const cached = initialPath ? (cache?.get(initialPath) ?? null) : null;
    return { path: cached ? (initialPath ?? null) : null, children: cached };
  });
  const [children, setChildren] = useState<DirEntry[] | null>(initial.children);
  const [childrenKey, setChildrenKey] = useState<string | null>(initial.path);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadedKeyRef = useRef<string | null>(initial.path);
  const loadedPathRef = useRef<string | null>(initial.path);
  const childrenRef = useRef<DirEntry[] | null>(initial.children);
  const generationRef = useRef(0);

  const show = useCallback((next: DirEntry[] | null) => {
    childrenRef.current = next;
    setChildren(next);
  }, []);

  const load = useCallback(
    async (path: string, key: string = path) => {
      const generation = ++generationRef.current;
      if (loadedKeyRef.current !== key) {
        const cached = cache?.get(path) ?? null;
        loadedKeyRef.current = key;
        loadedPathRef.current = path;
        setChildrenKey(key);
        show(cached);
        setLoading(cached === null);
      }
      setError(null);
      const isLatest = () => generation === generationRef.current;
      try {
        const result = await invokeCmd(CMD.FS_LIST_DIR, { path });
        if (!isLatest()) return;
        const merged = mergeDirEntries(childrenRef.current, result);
        for (const removed of merged.removed) cache?.forgetSubtree(removed);
        cache?.set(path, merged.entries);
        if (merged.entries !== childrenRef.current) show(merged.entries);
      } catch (e) {
        const msg = CommandError.is(e) ? e.message : String(e);
        logger.error(`fs_list_dir 失败 (${path}): ${msg}`);
        if (!isLatest()) return;
        cache?.delete(path);
        setError(tWorkspace("files.panel.loadFailed"));
        show([]);
      } finally {
        if (isLatest()) setLoading(false);
      }
    },
    [cache, show],
  );

  // 标记子项过期：折叠态下被改动后置空，下次展开重新拉取；在途请求与缓存一并作废。
  const reset = useCallback(() => {
    generationRef.current += 1;
    if (loadedPathRef.current) cache?.delete(loadedPathRef.current);
    loadedKeyRef.current = null;
    loadedPathRef.current = null;
    setChildrenKey(null);
    show(null);
    setLoading(false);
  }, [cache, show]);

  return { children, key: childrenKey, loading, error, load, reset };
}
