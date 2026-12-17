import { createContext, useContext, useMemo } from "react";
import type { Thread } from "../../../../entities/chat/types";
import type { ThreadLinkGroup } from "../threadLinkApi";
import type { ThreadLinkGroups } from "../threadLinkModel";
import { splitLinkMasters } from "./groupThreadsByLink";

/** 左栏主从挂载点的共享数据；没有 Provider 时各列表按无主从关系渲染。 */
export interface SidebarLinkContextValue {
  groups: ThreadLinkGroups;
  /** 主对话 id → 组内最近活动。 */
  activity: Readonly<Record<string, number>>;
  /** 项目 uuid → 项目名；全局对话（null）返回 undefined。 */
  projectName: (workspaceUuid: string | null | undefined) => string | undefined;
}

export const SidebarLinkContext = createContext<SidebarLinkContextValue | null>(null);

export function useSidebarLinkContext(): SidebarLinkContextValue | null {
  return useContext(SidebarLinkContext);
}

export interface SidebarMasterEntry {
  master: Thread;
  group: ThreadLinkGroup;
}

const NO_MASTERS: SidebarMasterEntry[] = [];

/** 列表挂载点：拆出要置顶的同项目主对话，其余交给原有排序与分页。 */
export function useSidebarLinkMasters(threads: Thread[]): {
  masters: SidebarMasterEntry[];
  rest: Thread[];
} {
  const link = useSidebarLinkContext();
  return useMemo(() => {
    if (!link) return { masters: NO_MASTERS, rest: threads };
    const { masters, rest } = splitLinkMasters(threads, link.groups, link.activity);
    if (masters.length === 0) return { masters: NO_MASTERS, rest: threads };
    return {
      masters: masters.flatMap((master) => {
        const group = link.groups[master.id];
        return group ? [{ master, group }] : [];
      }),
      rest,
    };
  }, [link, threads]);
}
