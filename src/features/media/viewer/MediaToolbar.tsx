/**
 * 查看器唯一的工具栏（查看态 / 编辑态共用）：左侧工具组（缩放旋转或标注工具，经 portal 填进来）
 * + 右侧动作组 + 最右的关闭按钮，单行不换行。放不下时右侧动作组收进「更多 ⋯」菜单，关闭按钮始终可见。
 */
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MoreHorizontal, X } from "../../../shared/ui/icons";
import { contextMenuItemClass } from "../../../shared/ui/overlay";
import { HoverTip, type HoverTipTriggerProps } from "../../../shared/ui/overlay/HoverTip";
import { MediaFloatingMenu, type MenuAnchor } from "../menu/MediaMenuItems";
import {
  MEDIA_I18N_NS,
  MEDIA_MORE_MENU_PLACEMENT,
  MEDIA_TIP_Z_CLASS,
  MEDIA_TOOLBAR_PLACEMENT,
  type MediaToolbarPlacement,
} from "./mediaViewerConstants";
import { MEDIA_TOOLBAR_CLASS, toolbarMenuAnchor } from "./mediaViewerLayout";
import {
  MEDIA_TOOLBAR_CLOSE_ICON_SIZE,
  MediaToolbarButton,
  MediaToolbarSeparator,
  type MediaToolbarButtonTone,
} from "./MediaToolbarButton";
import { useToolbarCollapse } from "./useToolbarCollapse";

export interface MediaToolbarAction {
  id: string;
  label: string;
  /** 悬停提示；缺省用 label。 */
  hint?: string;
  icon?: ReactNode;
  /** 在工具栏上显示文字（收进「更多」后总是显示文字）。 */
  text?: boolean;
  tone?: MediaToolbarButtonTone;
  disabled?: boolean;
  /** `anchor` 是触发按钮（或收起时的「更多」按钮）的边框，用来定位二级菜单。 */
  onSelect: (anchor: DOMRect) => void;
}

export interface MediaToolbarProps {
  testId: string;
  label: string;
  /** 左侧工具组的挂载点（portal 目标）。 */
  onToolsSlot?: (slot: HTMLElement | null) => void;
  actions: readonly MediaToolbarAction[];
  closeLabel: string;
  onClose: () => void;
  placement?: MediaToolbarPlacement;
}

function MoreMenu({
  anchor,
  actions,
  moreRect,
  placement,
  close,
}: {
  anchor: MenuAnchor;
  actions: readonly MediaToolbarAction[];
  moreRect: DOMRect;
  placement: MediaToolbarPlacement;
  close: () => void;
}) {
  return (
    <MediaFloatingMenu
      anchor={anchor}
      close={close}
      testId="media-toolbar-more-menu"
      placement={MEDIA_MORE_MENU_PLACEMENT[placement]}
    >
      {actions.map((action) => {
        const item = (tip?: HoverTipTriggerProps) => (
          <button
            key={action.id}
            {...tip?.getReferenceProps(tip.tipHandlers)}
            ref={tip?.ref}
            type="button"
            role="menuitem"
            data-menu-item={action.id}
            disabled={action.disabled}
            className={contextMenuItemClass()}
            onClick={() => {
              close();
              action.onSelect(moreRect);
            }}
          >
            {action.icon}
            <span>{action.label}</span>
          </button>
        );
        // 菜单项本身已显示文字：只有带补充说明的才挂轻提示（不用原生 title）。
        return action.hint ? (
          <HoverTip
            key={action.id}
            label={action.hint}
            placement="top"
            layerClassName={MEDIA_TIP_Z_CLASS}
          >
            {item}
          </HoverTip>
        ) : (
          item()
        );
      })}
    </MediaFloatingMenu>
  );
}

export function MediaToolbar({
  testId,
  label,
  onToolsSlot,
  actions,
  closeLabel,
  onClose,
  placement = MEDIA_TOOLBAR_PLACEMENT,
}: MediaToolbarProps) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const barRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement | null>(null);
  const collapsed = useToolbarCollapse(barRef, slotRef);
  const [moreRect, setMoreRect] = useState<DOMRect | null>(null);
  const setSlot = (slot: HTMLDivElement | null) => {
    slotRef.current = slot;
    onToolsSlot?.(slot);
  };
  const openMore = (event: MouseEvent<HTMLButtonElement>) =>
    setMoreRect(event.currentTarget.getBoundingClientRect());

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label={label}
      className={MEDIA_TOOLBAR_CLASS}
      data-testid={testId}
      data-collapsed={collapsed}
    >
      <div ref={setSlot} className="flex shrink-0 items-center gap-1 empty:hidden" />
      {actions.length > 0 && <MediaToolbarSeparator />}
      {collapsed ? (
        actions.length > 0 && (
          <MediaToolbarButton
            label={t("mediaViewer.more")}
            icon={<MoreHorizontal size={MEDIA_TOOLBAR_CLOSE_ICON_SIZE} />}
            onClick={openMore}
          />
        )
      ) : (
        <div className="flex shrink-0 items-center gap-1.5" data-testid="media-toolbar-actions">
          {actions.map((action) => (
            <MediaToolbarButton
              key={action.id}
              label={action.label}
              hint={action.hint}
              icon={action.icon}
              text={action.text}
              tone={action.tone}
              disabled={action.disabled}
              onClick={(event) => action.onSelect(event.currentTarget.getBoundingClientRect())}
            />
          ))}
        </div>
      )}
      <MediaToolbarSeparator />
      <MediaToolbarButton
        label={closeLabel}
        icon={<X size={MEDIA_TOOLBAR_CLOSE_ICON_SIZE} />}
        onClick={onClose}
      />
      {collapsed && moreRect && (
        <MoreMenu
          anchor={toolbarMenuAnchor(moreRect, placement, "end")}
          actions={actions}
          moreRect={moreRect}
          placement={placement}
          close={() => setMoreRect(null)}
        />
      )}
    </div>
  );
}
