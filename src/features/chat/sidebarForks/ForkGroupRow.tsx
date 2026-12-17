/**
 * 左栏的一「条」：原对话行，以及挂在它下面、缩进一级的 fork / 子任务对话（Q344 / Q345）。
 *
 * - 有子行时原对话行尾多一个展开钮：收起时显示子对话数 + chevron，展开时 chevron 转向下；
 *   收起时子对话的状态汇总到父行的状态位上。
 * - 悬停子行时父行一起亮悬停底、竖线加深（纯 CSS，见 constants）。
 * - 子行拖出分组 → 释放为独立对话：拖动中竖线变虚线，越过分组边界出现蓝线与提示。
 */
import { useCallback, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "../../../shared/ui/Collapse";
import { SidebarThreadItem } from "../../../components/Layout/SidebarThreadItem";
import type { SidebarThreadRowProps } from "../../../components/Layout/workspaceSidebar/sidebarRowTypes";
import {
  SIDEBAR_NESTED_RAIL_CLASS,
  useSidebarRowDepth,
} from "../../../components/Layout/workspaceSidebar/sidebarRowDepth";
import type { SidebarThreadDropResolver } from "../sidebarFolders/sidebarDropTarget";
import type { ForkUnit } from "./forkTree";
import { isForkGroupOpen, useForkExpandStore } from "./forkExpandStore";
import { useForkReleaseStore } from "./forkReleaseStore";
import { forkReleaseCandidate } from "./forkReleaseDrop";
import { ForkToggle } from "./ForkToggle";
import {
  FORK_GROUP_CLASS,
  FORK_KIDS_CLASS,
  FORK_PARENT_KID_HOVER_CLASS,
  FORK_RELEASE_HINT_CLASS,
  FORK_RELEASE_LINE_CLASS,
  KEEP_ROW_CLASS,
} from "./constants";

type ItemProps = Pick<
  ComponentProps<typeof SidebarThreadItem>,
  "moveTargets" | "currentFolderId" | "onMoveToFolder" | "extraMenuEntries"
>;

export interface ForkGroupRowProps {
  unit: ForkUnit;
  rowProps: SidebarThreadRowProps;
  itemProps: ItemProps;
  threadMeta?: (thread: ForkUnit["thread"]) => string | undefined;
  resolveDropTarget?: SidebarThreadDropResolver;
  /** 当前对话不在显示范围里、临时留在底部的那一条：行首画品牌色竖线。 */
  keep?: boolean;
}

export function ForkGroupRow({
  unit,
  rowProps,
  itemProps,
  threadMeta,
  resolveDropTarget,
  keep = false,
}: ForkGroupRowProps) {
  const { t } = useTranslation("workspace");
  const { thread, kids } = unit;
  const railClass = SIDEBAR_NESTED_RAIL_CLASS[useSidebarRowDepth()];
  const activeIsKid = kids.some((kid) => kid.id === rowProps.activeThreadId);
  const record = useForkExpandStore((s) => s.open[thread.id]);
  const setOpen = useForkExpandStore((s) => s.set);
  const release = useForkReleaseStore((s) => s.release);
  const open = kids.length > 0 && isForkGroupOpen(record, activeIsKid);
  const [leaving, setLeaving] = useState(false);
  const kidsRef = useRef<HTMLDivElement | null>(null);
  const lineRef = useRef<HTMLDivElement | null>(null);

  // 多选整批拖动时不给「释放为独立对话」的落点：释放只对拖动的这一条有意义。
  const kidDropTarget = useCallback<SidebarThreadDropResolver>(
    (kidId, x, y, batch) =>
      (batch
        ? null
        : forkReleaseCandidate(kidsRef.current, lineRef.current, x, y, () =>
            release(kidId, thread.id),
          )) ??
      (batch ? resolveDropTarget?.(kidId, x, y, batch) : resolveDropTarget?.(kidId, x, y)) ??
      null,
    [release, resolveDropTarget, thread.id],
  );

  const expandSlot =
    kids.length > 0 ? (
      <ForkToggle open={open} count={kids.length} onToggle={() => setOpen(thread.id, !open)} />
    ) : undefined;

  const shared = {
    ...itemProps,
    onSwitch: rowProps.onSwitch,
    onDelete: rowProps.onDelete,
    onRename: rowProps.onRename,
    onTogglePin: rowProps.onTogglePin,
  };

  return (
    <div className={FORK_GROUP_CLASS} data-testid="sidebar-fork-group" data-thread-id={thread.id}>
      <SidebarThreadItem
        thread={thread}
        isActive={rowProps.activeThreadId === thread.id}
        meta={threadMeta?.(thread)}
        resolveDropTarget={resolveDropTarget}
        activityIds={open ? undefined : kids.map((kid) => kid.id)}
        expandSlot={expandSlot}
        rowClassName={[open && FORK_PARENT_KID_HOVER_CLASS, keep && KEEP_ROW_CLASS]
          .filter(Boolean)
          .join(" ")}
        {...shared}
      />
      {kids.length > 0 && (
        <Collapse open={open}>
          <div
            ref={kidsRef}
            className={`${railClass} ${FORK_KIDS_CLASS}`}
            data-testid="sidebar-fork-kids"
            data-leaving={leaving || undefined}
          >
            {kids.map((kid) => (
              <SidebarThreadItem
                key={kid.id}
                thread={kid}
                isActive={rowProps.activeThreadId === kid.id}
                meta={threadMeta?.(kid)}
                nested
                forkKid
                resolveDropTarget={kidDropTarget}
                onDragStateChange={setLeaving}
                {...shared}
              />
            ))}
          </div>
          <div
            ref={lineRef}
            className={FORK_RELEASE_LINE_CLASS}
            data-testid="sidebar-fork-release-line"
          >
            <span className={FORK_RELEASE_HINT_CLASS}>{t("sidebar.forkReleaseHint")}</span>
          </div>
        </Collapse>
      )}
    </div>
  );
}
