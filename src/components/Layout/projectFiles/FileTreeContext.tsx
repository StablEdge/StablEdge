import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { MenuTarget } from "./useFileContextMenu";
import type { DirChildrenCache } from "../../../features/workspace-cache";
import { subscribeTreeDropHover, noteTreeDropHover } from "./treeDropTarget";
import { registerTreeHoverDir } from "../../../platform/localFileDrag";

/**
 * 文件树共享上下文：供递归 `FileTreeNode` 触发右键菜单、并按路径感知刷新。
 *
 * `reloadVersions[path]` 自增即表示该目录内容已变（新建/删除/重命名/粘贴），
 * 对应节点据此重新拉取子项；菜单的实际动作与模态由 `ProjectFilePanel` 持有。
 */
export interface FileTreeContextValue {
  openMenu: (e: React.MouseEvent, target: MenuTarget) => void;
  reloadVersions: Record<string, number>;
  /**
   * 订阅全局刷新（外部/agent 改动后自动刷新）：触发时展开中的目录节点各自重拉。
   * 走订阅而不是放一个代次进上下文，刷新本身才不会让整棵树跟着重渲。
   */
  subscribeRefresh: (listener: () => void) => () => void;
  /** 全局展开/收起指令：nonce 跃变时目录节点按 mode 同步状态。 */
  expansionCommand: { mode: "expand" | "collapse"; nonce: number };
  /** 当前选中的文件/文件夹绝对路径集合（支持 Ctrl/Cmd 多选与 Shift 范围选择）；空数组为无选中。 */
  selectedPaths: string[];
  /**
   * 选中某节点。
   * - `additive`（Ctrl/Cmd）：在已选集合内切换该路径；
   * - `range`（Shift）：从锚点到该路径按可见顺序成片选中；
   * - 默认：单选替换，并更新锚点。
   */
  selectPath: (path: string, options?: { additive?: boolean; range?: boolean }) => void;
  /**
   * OS / 树内拖拽悬停足够久后要自动展开的目录绝对路径。
   * 节点匹配后只负责展开，离开悬停不会因此折叠。
   */
  dropExpandDir: string | null;
  /** SSH 远程树：没有本机文件，打开方式里去掉系统程序与外部编辑器。 */
  remote: boolean;
  /**
   * 当前工作区的文件树缓存（子项 + 展开状态）；切回工作区时节点先按它同步显示，
   * 再在后台校准。缺省时不缓存。
   */
  treeCache?: DirChildrenCache;
}

const FileTreeContext = createContext<FileTreeContextValue | null>(null);

export const FileTreeProvider = FileTreeContext.Provider;

/** 订阅拖拽悬停展开目录；同时把延迟逻辑接到树内指针拖拽。 */
export function useTreeDropExpandDir(): string | null {
  const [dir, setDir] = useState<string | null>(null);
  useEffect(() => subscribeTreeDropHover(setDir), []);
  useEffect(() => registerTreeHoverDir(noteTreeDropHover), []);
  return dir;
}

/**
 * 树级刷新信号：`nonce` 每次变化（跳过首次挂载）通知所有订阅节点重拉。
 * 返回的 `subscribe` 引用稳定，可直接放进上下文。
 */
export function useTreeRefreshSignal(nonce: number): FileTreeContextValue["subscribeRefresh"] {
  const [signal] = useState(() => {
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      emit: () => {
        for (const listener of [...listeners]) listener();
      },
    };
  });
  const prevNonce = useRef(nonce);
  useEffect(() => {
    if (nonce === prevNonce.current) return;
    prevNonce.current = nonce;
    signal.emit();
  }, [nonce, signal]);
  return signal.subscribe;
}

export function useFileTree(): FileTreeContextValue {
  const ctx = useContext(FileTreeContext);
  if (!ctx) throw new Error("useFileTree 必须在 FileTreeProvider 内使用");
  return ctx;
}
