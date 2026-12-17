/**
 * 左栏跨项目拖拽 = 设为协作对话（用户 11-21 选方案 A）。
 *
 * 项目抽屉（ProjectFolderTree）与跨项目主从组行（useCrossGroupItemProps）共用这一对回调，
 * 注入 `resolveSidebarDrop` 的 `linkThread` / `canLinkTo`：
 * - 落点是从对话时先换算到它的主对话，与标签栏 `resolveMergeTarget` 同口径；
 * - 合法性复用 `threadLinkModel.canLink`（自身、已从属、层级、上限）；
 * - 同项目里的对话、同项目主从组不走这里，保证同项目的分组行为不变。
 * 拖拽时才读 store，回调本身不随 store 变化重建。
 */
import { useChatStore } from "../../../../stores/chatStore";
import { canLink, masterOf, type ThreadLinkGroups } from "../threadLinkModel";
import { useThreadLinkStore } from "../threadLinkStore";

export interface SidebarLinkDropHandlers {
  linkThread: (sourceThreadId: string, targetThreadId: string) => void;
  canLinkTo: (sourceThreadId: string, targetThreadId: string) => boolean;
}

function linkMasterOf(groups: ThreadLinkGroups, targetThreadId: string): string {
  return masterOf(groups, targetThreadId) ?? targetThreadId;
}

/** `workspaceUuid`：拖拽源所在项目，用来排除同项目落点。 */
export function sidebarLinkDropHandlers(workspaceUuid: string): SidebarLinkDropHandlers {
  return {
    linkThread: (sourceThreadId, targetThreadId) => {
      const store = useThreadLinkStore.getState();
      void store.link(sourceThreadId, linkMasterOf(store.groups, targetThreadId));
    },
    canLinkTo: (sourceThreadId, targetThreadId) => {
      const { groups } = useThreadLinkStore.getState();
      const masterId = linkMasterOf(groups, targetThreadId);
      if (!canLink(groups, sourceThreadId, masterId).ok) return false;
      if (groups[masterId]?.cross_workspace === true) return true;
      const master = useChatStore.getState().threads.find((thread) => thread.id === masterId);
      return (master?.workspaceUuid ?? null) !== workspaceUuid;
    },
  };
}
