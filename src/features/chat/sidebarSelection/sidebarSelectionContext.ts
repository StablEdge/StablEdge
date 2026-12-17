import { createContext } from "react";

/**
 * 一个抽屉给它里面的对话行提供的多选范围。不在任何抽屉里的对话行（跨项目主从组等）
 * 拿不到它：Ctrl+点击按普通点击处理，菜单里也没有「创建分组」。
 */
export interface SidebarSelectionScope {
  /** 选区范围 id：项目抽屉用项目 uuid，其余抽屉用组件实例 id。 */
  scope: string;
  /** 项目抽屉才有：给定对话里能放进分组的那些（本项目、非置顶）。 */
  groupable?: (ids: readonly string[]) => string[];
  /** 项目抽屉才有：打开新建分组模态，确认后把这些对话放进去。 */
  createFolderWith?: (ids: string[]) => void;
}

export const SidebarSelectionContext = createContext<SidebarSelectionScope | null>(null);
