import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Thread } from "../../../entities/chat/types";
import type { SidebarThreadDropResolver } from "../../../features/chat/sidebarFolders/sidebarDropTarget";
import { SIDEBAR_THREAD_BATCH, SIDEBAR_THREAD_FIRST_COUNT } from "./constants";
import { SIDEBAR_ROW_TEXT_INSET_CLASS, useSidebarRowDepth } from "./sidebarRowDepth";
import { SidebarListPager } from "./SidebarListPager";
import { useSidebarListHold } from "./useSidebarListHold";
import { useSidebarLinkMasters } from "../../../features/chat/master-slave/sidebar/sidebarLinkContext";
import { MasterThreadRow } from "../../../features/chat/master-slave/sidebar/MasterThreadRow";
import { useSidebarMasterSlaveEntries } from "../../../features/chat/master-slave/sidebarMasterSlaveEntries";
import type { ForkUnit } from "../../../features/chat/sidebarForks/forkTree";
import { ForkGroupRow } from "../../../features/chat/sidebarForks/ForkGroupRow";
import { useForkReleaseStore } from "../../../features/chat/sidebarForks/forkReleaseStore";
import { useForkMenuEntries } from "../../../features/chat/sidebarForks/forkMenuEntries";
import {
  buildSidebarListModel,
  kidParentsOf,
} from "../../../features/chat/sidebarForks/sidebarListModel";
import {
  KEEP_HINT_CLASS,
  PINNED_DIVIDER_CLASS,
} from "../../../features/chat/sidebarForks/constants";
import type { SidebarThreadRowProps } from "./sidebarRowTypes";

export type { SidebarThreadRowProps } from "./sidebarRowTypes";

/** 「移动到子抽屉」菜单里的一项。 */
export interface SidebarFolderTarget {
  id: string;
  name: string;
}

/**
 * 抽屉内的一列对话（Q344）：置顶在前、不占名额，其余按「条」（原对话连同 fork）取最近 6 条，
 * 「加载更多」每次多 10 条；当前对话不在范围里时临时留在底部。项目根层与子抽屉各自分页。
 * 在列表里连续点选期间不收起，离开左栏后再收（useSidebarListHold）。
 */
export function SidebarThreadList({
  threads,
  rowProps,
  emptyText,
  threadMeta,
  moveTargets,
  currentFolderId,
  onMoveThread,
  resolveDropTarget,
  className = "",
}: {
  threads: Thread[];
  rowProps: SidebarThreadRowProps;
  emptyText: string;
  threadMeta?: (thread: Thread) => string | undefined;
  /** 「移动到子抽屉」的候选；没有候选（非项目抽屉）时不显示这一组菜单项。 */
  moveTargets?: SidebarFolderTarget[];
  /** 当前所在的子抽屉；根层为 `null`。 */
  currentFolderId?: string | null;
  onMoveThread?: (threadId: string, folderId: string | null) => void;
  /** 拖拽对话时的侧栏落点解析；不传则只能拖进聊天输入框。 */
  resolveDropTarget?: SidebarThreadDropResolver;
  className?: string;
}) {
  const { t } = useTranslation("workspace");
  const active = rowProps.activeThreadId;
  const textInset = SIDEBAR_ROW_TEXT_INSET_CLASS[useSidebarRowDepth()];
  const { visibleCount, lingerId, setCount, rootRef, onPointerDownCapture } =
    useSidebarListHold(active);
  // 主从挂载点：同项目主对话固定在最上方（早于置顶），不占分页名额。
  const link = useSidebarLinkMasters(threads);
  const masterSlaveEntries = useSidebarMasterSlaveEntries();
  const released = useForkReleaseStore((s) => s.released);
  const model = useMemo(
    () => buildSidebarListModel(link.rest, released, visibleCount, active, lingerId),
    [link.rest, released, visibleCount, active, lingerId],
  );
  const kidParents = useMemo(() => kidParentsOf(model), [model]);
  const menuEntries = useForkMenuEntries(link.rest, kidParents, released, masterSlaveEntries);

  if (model.empty && link.masters.length === 0) {
    return (
      <p className={`py-1.5 pr-2 text-micro text-fg-history-inactive ${textInset} ${className}`}>
        {emptyText}
      </p>
    );
  }

  const itemProps = {
    moveTargets,
    currentFolderId,
    onMoveToFolder: onMoveThread,
    extraMenuEntries: menuEntries,
  };
  const renderUnit = (unit: ForkUnit, keep = false) => (
    <ForkGroupRow
      key={unit.thread.id}
      unit={unit}
      rowProps={rowProps}
      itemProps={itemProps}
      threadMeta={threadMeta}
      resolveDropTarget={resolveDropTarget}
      keep={keep}
    />
  );

  return (
    <div
      ref={rootRef}
      data-sidebar-thread-list=""
      className={className}
      onPointerDownCapture={onPointerDownCapture}
    >
      {link.masters.map(({ master, group }) => (
        <MasterThreadRow
          key={master.id}
          master={master}
          group={group}
          rowProps={rowProps}
          itemProps={{
            moveTargets,
            currentFolderId,
            onMoveToFolder: onMoveThread,
            resolveDropTarget,
          }}
        />
      ))}
      {model.pinned.map((unit) => renderUnit(unit))}
      {model.pinned.length > 0 && model.visible.length > 0 && (
        <div
          aria-hidden="true"
          data-testid="sidebar-pinned-divider"
          className={PINNED_DIVIDER_CLASS}
        />
      )}
      {model.visible.map((unit) => renderUnit(unit))}
      {(model.kept || model.lingering) && (
        <div data-testid="sidebar-thread-kept">
          <p className={`${KEEP_HINT_CLASS} ${textInset}`}>
            {t("sidebar.keptHint", { count: visibleCount })}
          </p>
          {model.lingering && renderUnit(model.lingering, true)}
          {model.kept && renderUnit(model.kept, true)}
        </div>
      )}
      <SidebarListPager
        remaining={model.remaining}
        canCollapse={model.canCollapse}
        onLoadMore={() => setCount(visibleCount + SIDEBAR_THREAD_BATCH)}
        onCollapse={() => setCount(SIDEBAR_THREAD_FIRST_COUNT)}
      />
    </div>
  );
}
