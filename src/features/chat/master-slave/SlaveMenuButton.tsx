/**
 * 标签组末尾的 ▾：点开「协作对话」下拉。上面是协作对话列表（整行可拖到标签栏或对话区），
 * 下面依次是「全部在左栏展开」「固定展开」开关、分隔线、「解除全部协作」，底部一行拖动提示。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Pin, Unlink } from "../../../shared/ui/icons";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_PANEL_CLASS,
  DropdownShell,
} from "../../../shared/ui/overlay";
import { useTabBarDrag } from "../../../shared/ui/tabDragContext";
import type { TabReorderPlacement } from "../../../shared/ui/tabDropGeometry";
import { useChatStore } from "../../../stores/chatStore";
import { NetworkIcon } from "./NetworkIcon";
import { MENU_NAV_KEYS, moveMenuFocus } from "./menuFocus";
import { useSlaveMenuRows } from "./useSlaveMenuRows";
import { useMasterSlaveDialogStore } from "./masterSlaveDialogStore";
import { useCapsuleStore } from "./capsuleStore";
import { useSidebarMasterExpandStore } from "./sidebar/sidebarMasterExpandStore";
import { QuestionPendingButton } from "./question/QuestionPendingBadge";
import { SlaveMenuRowItem } from "./SlaveMenuRowItem";
import {
  SLAVE_MENU_ACTION_CLASS,
  SLAVE_MENU_ACTION_DANGER_CLASS,
  SLAVE_MENU_CHECK_CLASS,
  SLAVE_MENU_DRAG_FADE_MS,
  SLAVE_MENU_DRAGGING_CLASS,
  SLAVE_MENU_FADE_CLASS,
  SLAVE_MENU_FOOTER_CLASS,
  SLAVE_MENU_HEADER_CLASS,
  SLAVE_MENU_ICON_SIZE,
  SLAVE_MENU_IDLE_CLASS,
  SLAVE_MENU_LIST_CLASS,
  SLAVE_MENU_OFFSET_PX,
  SLAVE_MENU_PLACEMENT,
  SLAVE_MENU_TRIGGER_ACTIVE_CLASS,
  SLAVE_MENU_TRIGGER_CLASS,
  slaveMenuMinWidth,
} from "./constants";

export interface SlaveMenuButtonProps {
  masterId: string;
  /** 标签栏 id：「解除全部协作」的确认框挂在发起的那一栏。 */
  ownerId: string;
  /**
   * 当前激活的标签若是本组从对话，给出它：▾ 提示里带其标题，下拉里该行标为当前。
   */
  activeSlaveId: string | null;
  /** 是否已固定展开（协作对话常驻标签栏）。 */
  expanded: boolean;
  onOpenSlave: (slaveId: string) => void;
  /** 下拉里的一行拖到本标签栏上松手：在插入线处打开。 */
  onDropSlave?: (slaveId: string, targetId: string | null, placement: TabReorderPlacement) => void;
  /** 下拉的定位基准：整个标签组外框。未给出时退回按 ▾ 按钮定位。 */
  anchor?: Element | null;
}

/** 落在对话区（非输入框）：在落点所在的那一栏打开该对话。 */
function openInPaneAt(slaveId: string, clientX: number, clientY: number): void {
  const pane = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>("[data-chat-group]")?.dataset.chatGroup;
  if (pane) useChatStore.getState().moveThreadToGroup(pane, slaveId);
}

export function SlaveMenuButton({
  masterId,
  ownerId,
  activeSlaveId,
  expanded,
  onOpenSlave,
  onDropSlave,
  anchor = null,
}: SlaveMenuButtonProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [groupWidth, setGroupWidth] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const tabDrag = useTabBarDrag();
  const openTabIds = useChatStore((s) => s.openTabIds);
  const { rows } = useSlaveMenuRows(masterId);
  const activeRow = rows.find((row) => row.id === activeSlaveId) ?? null;

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => moveMenuFocus(listRef.current, MENU_NAV_KEYS.HOME));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const setMenuOpen = (next: boolean) => {
    // 下拉宽度不小于整个标签组。
    if (next) setGroupWidth(anchor?.getBoundingClientRect().width ?? 0);
    setOpen(next);
  };
  const close = () => setOpen(false);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (moveMenuFocus(listRef.current, event.key)) event.preventDefault();
  };
  const countLabel = t("masterSlave.capsule.slaveCount", { count: rows.length });
  const triggerLabel = activeRow
    ? t("masterSlave.capsule.menuActive", { count: rows.length, title: activeRow.title })
    : countLabel;

  /**
   * 整行拖动走所在标签栏的同一个拖拽会话（插入线、影子、Esc、标签栏外落点都与拖标签一致）。
   * 固定展开时下拉不关，拖动中半透明且不挡落点；否则一开始拖就收起。
   */
  const beginRowDrag = (slaveId: string, title: string, event: PointerEvent<HTMLElement>) => {
    tabDrag?.beginDrag(slaveId, event, {
      item: { id: slaveId, title, active: false },
      onStart: () => (expanded ? setDragging(true) : close()),
      onEnd: () => setDragging(false),
      onBarDrop: (targetId, placement) => onDropSlave?.(slaveId, targetId, placement),
      onUnhandledDrop: (x, y) => openInPaneAt(slaveId, x, y),
    });
  };

  return (
    <>
      <DropdownShell
        within="panel"
        open={open}
        onOpenChange={setMenuOpen}
        placement={SLAVE_MENU_PLACEMENT}
        offset={SLAVE_MENU_OFFSET_PX}
        positionReference={anchor}
        role="menu"
        className={`${CONTEXT_MENU_PANEL_CLASS} ${SLAVE_MENU_LIST_CLASS} ${SLAVE_MENU_FADE_CLASS} ${
          dragging ? SLAVE_MENU_DRAGGING_CLASS : ""
        }`}
        style={{
          minWidth: slaveMenuMinWidth(groupWidth),
          transitionDuration: `${SLAVE_MENU_DRAG_FADE_MS}ms`,
        }}
        floatingProps={{
          "data-testid": "slave-menu",
          ...(dragging ? { "data-dragging": "true" } : {}),
        }}
        trigger={({ ref, getReferenceProps }) => (
          // 用户 11-02 19:45：只留小 ▾；11-03：▾ 是组框里的透明小图标按钮，悬停 / 展开才有底色。
          <button
            ref={ref}
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={triggerLabel}
            title={triggerLabel}
            data-testid="capsule-slave-menu"
            data-active-slave={activeRow?.id}
            className={`${SLAVE_MENU_TRIGGER_CLASS} ${
              activeRow ? SLAVE_MENU_TRIGGER_ACTIVE_CLASS : SLAVE_MENU_IDLE_CLASS
            }`}
            {...getReferenceProps()}
          >
            <ChevronDown size={SLAVE_MENU_ICON_SIZE} aria-hidden />
          </button>
        )}
      >
        <div ref={listRef} onKeyDown={onKeyDown} aria-label={countLabel}>
          <div className={SLAVE_MENU_HEADER_CLASS} data-testid="slave-menu-header">
            <span>{t("masterSlave.capsule.menuTitle")}</span>
            <span data-testid="slave-menu-count" className="tabular-nums">
              {rows.length}
            </span>
          </div>
          {rows.map((row) => (
            <SlaveMenuRowItem
              key={row.id}
              row={row}
              active={row.id === activeSlaveId}
              open={openTabIds.includes(row.id)}
              onPointerDown={(event) => beginRowDrag(row.id, row.title, event)}
              onSelect={() => {
                if (tabDrag?.consumeSuppressedClick()) return;
                close();
                onOpenSlave(row.id);
              }}
            />
          ))}
          <div className={CONTEXT_MENU_DIVIDER_CLASS} role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="slave-menu-expand-sidebar"
            className={SLAVE_MENU_ACTION_CLASS}
            onClick={() => {
              close();
              useSidebarMasterExpandStore.getState().set(masterId, "master", true);
              useSidebarMasterExpandStore.getState().set(masterId, "group", true);
            }}
          >
            <NetworkIcon size={SLAVE_MENU_ICON_SIZE} />
            {t("masterSlave.capsule.expandInSidebar")}
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={expanded}
            data-testid="slave-menu-pin-expand"
            className={SLAVE_MENU_ACTION_CLASS}
            onClick={() => {
              close();
              useCapsuleStore.getState().setExpanded(masterId, !expanded);
            }}
          >
            <Pin size={SLAVE_MENU_ICON_SIZE} aria-hidden />
            {t("masterSlave.menu.pinExpand")}
            {expanded ? (
              <Check
                size={SLAVE_MENU_ICON_SIZE}
                aria-hidden
                data-testid="slave-menu-pin-check"
                className={SLAVE_MENU_CHECK_CLASS}
              />
            ) : null}
          </button>
          <div className={CONTEXT_MENU_DIVIDER_CLASS} role="separator" />
          <button
            type="button"
            role="menuitem"
            data-testid="slave-menu-unlink-all"
            className={SLAVE_MENU_ACTION_DANGER_CLASS}
            onClick={() => {
              close();
              useMasterSlaveDialogStore.getState().askUnlinkAll(ownerId, masterId);
            }}
          >
            <Unlink size={SLAVE_MENU_ICON_SIZE} aria-hidden />
            {t("masterSlave.menu.unlinkAll")}
          </button>
          <div className={SLAVE_MENU_FOOTER_CLASS} data-testid="slave-menu-drag-hint">
            {t("masterSlave.capsule.dragHint")}
          </div>
        </div>
      </DropdownShell>
      <QuestionPendingButton masterId={masterId} />
    </>
  );
}
