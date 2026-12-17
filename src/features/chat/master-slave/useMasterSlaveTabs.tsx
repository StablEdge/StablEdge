import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import type {
  TabMergeHover,
  TabMergeOptions,
  TabReorderPlacement,
  WorkspaceTabItem,
  WorkspaceTabRunWrapper,
} from "../../../shared/ui/WorkspaceTabBar";
import {
  arrangeCapsuleTabs,
  canStartMergeDrag,
  planReorder,
  resolveMergeTarget,
  verdictForMerge,
} from "./capsuleLayout";
import { CapsuleFrame } from "./CapsuleFrame";
import { NetworkIcon } from "./NetworkIcon";
import { useCapsuleStore } from "./capsuleStore";
import { closeCapsule, installCapsuleSync, openSlaveTab } from "./capsuleSync";
import { applyReorderPlan, placeTabInGroup } from "./capsulePlacement";
import { useThreadLinkStore } from "./threadLinkStore";

export interface MasterSlaveTabsInput {
  groupId: string;
  tabIds: string[];
  activeId: string | null;
  tabItems: WorkspaceTabItem[];
  reorderTab: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  closeTabInGroup: (groupId: string, id: string) => void;
  /**
   * 主对话标签的图标位（网络图标叠加运行 / 未读 / 中断 / 工作树 / 前置等状态）。
   * 不传时只画网络图标。
   */
  masterIconOf?: (id: string) => ReactNode;
}

/** 主对话标签网络图标的尺寸：与普通对话标签图标一致。 */
export const MASTER_TAB_ICON_SIZE = 13;

export interface MasterSlaveTabsResult {
  tabs: WorkspaceTabItem[];
  merge: TabMergeOptions;
  tabRunWrapper: WorkspaceTabRunWrapper;
  onReorder: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  onClose: (id: string) => void;
  mergeHover: TabMergeHover | null;
  /** 合并提示条要显示的主对话（已换算到胶囊主对话）。 */
  mergeMasterId: string | null;
}

/** 对话标签栏的主从接线：胶囊排列与从对话下拉、合并拖拽、拖出解除、关闭整个胶囊。 */
export function useMasterSlaveTabs(input: MasterSlaveTabsInput): MasterSlaveTabsResult {
  const { groupId, tabIds, activeId, tabItems, reorderTab, closeTabInGroup, masterIconOf } = input;
  const groups = useThreadLinkStore((s) => s.groups);
  const records = useCapsuleStore((s) => s.records);
  const threads = useChatStore((s) => s.threads);
  const [mergeHover, setMergeHover] = useState<TabMergeHover | null>(null);
  useEffect(() => installCapsuleSync(), []);

  const layout = useMemo(
    () => arrangeCapsuleTabs(tabIds, groups, (id) => Boolean(records[id]?.expanded), activeId),
    [tabIds, groups, records, activeId],
  );
  const titleOf = (id: string) =>
    resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? "");

  const byId = new Map(tabItems.map((tab) => [tab.id, tab]));
  const tabs = layout.order.flatMap((id) => {
    const tab = byId.get(id);
    if (!tab) return [];
    // 主对话：图标位换成与左栏主对话行同一个网络图标，标题后不再挂「主」字（用户 11-07）。
    if (layout.runs[id]) {
      const icon = masterIconOf ? (
        masterIconOf(id)
      ) : (
        <NetworkIcon size={MASTER_TAB_ICON_SIZE} className="text-fg-muted" />
      );
      return [{ ...tab, grouped: true, icon }];
    }
    return [layout.capsuleOf[id] ? { ...tab, grouped: true } : tab];
  });

  const tabRunWrapper: WorkspaceTabRunWrapper = {
    keyOf: (tab) => layout.capsuleOf[tab.id] ?? null,
    render: (masterId, _tabs, children: ReactNode) => {
      const run = layout.runs[masterId];
      if (!run) return children;
      return (
        <CapsuleFrame
          run={run}
          ownerId={groupId}
          activeSlaveId={activeId !== null && run.openSlaves.includes(activeId) ? activeId : null}
          ghosts={run.ghostSlaves.map((id) => ({ id, title: titleOf(id) }))}
          onOpenSlave={(id) => openSlaveTab(groupId, id)}
          onDropSlave={dropSlaveOnBar}
        >
          {children}
        </CapsuleFrame>
      );
    },
  };

  const merge: TabMergeOptions = {
    canMerge: (sourceId, targetId) => verdictForMerge(groups, layout, sourceId, targetId),
    canStartMerge: (sourceId, targetId) => canStartMergeDrag(groups, layout, sourceId, targetId),
    onMergeDrop: (sourceId, targetId) => {
      const masterId = resolveMergeTarget(layout, targetId);
      void useThreadLinkStore.getState().link(sourceId, masterId);
    },
    onMergeHover: setMergeHover,
  };

  const onReorder = (dragId: string, targetId: string, placement: TabReorderPlacement) =>
    applyReorderPlan(planReorder(groups, layout, dragId, targetId, placement), reorderTab);

  /**
   * 下拉里的协作对话落在本栏：先在本栏打开，再按插入线走与拖标签相同的排序规划。
   * 落在组框内 = 组内重排（仍是组内标签）；落在组外 = 与标签拖出组一致（解除后排到落点）。
   */
  const dropSlaveOnBar = (
    slaveId: string,
    targetId: string | null,
    placement: TabReorderPlacement,
  ) => placeTabInGroup(groupId, slaveId, targetId, placement);

  const onClose = (id: string) => {
    if (layout.runs[id] && closeCapsule(groupId, id)) return;
    closeTabInGroup(groupId, id);
  };

  return {
    tabs,
    merge,
    tabRunWrapper,
    onReorder,
    onClose,
    mergeHover,
    mergeMasterId: mergeHover ? resolveMergeTarget(layout, mergeHover.targetId) : null,
  };
}
