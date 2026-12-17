import { Loader2 } from "../../../shared/ui/icons";
import type { MouseEventHandler, ReactNode, RefObject } from "react";
import { MoreMenu } from "../../../shared/ui/MoreMenu";
import { WORKSPACE_HEADER_ICON_BUTTON_NARROW_CLASS } from "../../../shared/ui/workspacePaneStyles";
import { WorkspaceHeader } from "../../../shared/ui/WorkspaceHeader";
import { PaneHideButton } from "../../../features/chat-workspace/PaneHideButton";
import { TREE_LIST_ATTR } from "./treeDropTarget";

const COMPACT_HEADER_BUTTON_CLASS =
  "rounded p-1 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-40";
const COMPACT_ICON_SIZE = 12;
/**
 * 可折叠按钮和「更多」菜单的切换阈值与按钮缩小的阈值同为 280px（见 WORKSPACE_HEADER_ICON_BUTTON_NARROW_CLASS）。
 * 用容器查询而不是 JS 测量：拖分隔条时宽度逐帧变，测量会在阈值附近反复重渲。
 */
const COLLAPSIBLE_GROUP_CLASS = "hidden items-center gap-1 @[280px]:flex";
const OVERFLOW_MENU_SLOT_CLASS = "flex @[280px]:hidden";
/**
 * 窄栏（不足 280px）时按钮缩到 24px，标题条原本只有 37px：局部把最小高度压回 24px + 上下内边距 + 底边，
 * 够宽后用 inherit 还原成主题 / 默认值。
 */
const NARROW_HEADER_HEIGHT_CLASS =
  "[--pane-header-height:calc(2.25rem_+_1px)] @[280px]:[--pane-header-height:inherit]";

export interface FileTreeColumnAction {
  id: string;
  icon: ReactNode;
  label: string;
  tooltip?: string;
  onClick: () => void;
  disabled?: boolean;
  /** 次要操作：窄栏时收进「更多」菜单，把宽度让给项目名（U-14）。排在常驻按钮之后。 */
  collapsible?: boolean;
}

export function FileTreeColumnView({
  title,
  titleIcon,
  titlePath,
  titleTooltip,
  actions,
  overflowLabel,
  compactHeader = false,
  showPaneHide = false,
  listRef,
  loading,
  error,
  empty,
  emptyLabel,
  tree,
  onListContextMenu,
  listClassName,
  listOverlay,
  footer,
  contextMenu,
  modalSlots,
}: {
  title: ReactNode;
  titleIcon?: ReactNode;
  titlePath?: ReactNode;
  titleTooltip?: string;
  actions?: FileTreeColumnAction[];
  /** 「更多」按钮的无障碍名；不给就不折叠，collapsible 的按钮始终平铺。 */
  overflowLabel?: string;
  compactHeader?: boolean;
  /** 在标题头末尾放收起整个文件区的 X；联调组只给最上方的分区。 */
  showPaneHide?: boolean;
  listRef?: RefObject<HTMLDivElement | null>;
  loading: boolean;
  error?: string | null;
  empty: boolean;
  emptyLabel: ReactNode;
  tree: ReactNode;
  onListContextMenu?: MouseEventHandler<HTMLDivElement>;
  listClassName?: string;
  listOverlay?: ReactNode;
  footer?: ReactNode;
  contextMenu?: ReactNode;
  modalSlots?: ReactNode;
}) {
  const foldable = Boolean(overflowLabel) && !compactHeader;
  const pinned = actions?.filter((action) => !foldable || !action.collapsible) ?? [];
  const folded = foldable ? (actions?.filter((action) => action.collapsible) ?? []) : [];
  const renderButton = (action: FileTreeColumnAction) => (
    <button
      key={action.id}
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      className={
        compactHeader ? COMPACT_HEADER_BUTTON_CLASS : WORKSPACE_HEADER_ICON_BUTTON_NARROW_CLASS
      }
      title={action.tooltip ?? action.label}
      aria-label={action.label}
    >
      {action.icon}
    </button>
  );
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col @container">
        <WorkspaceHeader
          className={
            compactHeader
              ? "h-9 bg-surface-elevated py-0 [--pane-header-height:2.25rem]"
              : NARROW_HEADER_HEIGHT_CLASS
          }
          contentClassName="flex min-w-0 items-center gap-1.5 px-1"
          rightActions={
            actions?.length || showPaneHide ? (
              <>
                {pinned.map(renderButton)}
                {folded.length > 0 && overflowLabel ? (
                  <>
                    <div className={COLLAPSIBLE_GROUP_CLASS}>{folded.map(renderButton)}</div>
                    <span className={OVERFLOW_MENU_SLOT_CLASS}>
                      <MoreMenu
                        label={overflowLabel}
                        items={folded.map((action) => ({
                          id: action.id,
                          label: action.label,
                          icon: action.icon,
                          title: action.tooltip,
                          disabled: action.disabled,
                          onSelect: action.onClick,
                        }))}
                      />
                    </span>
                  </>
                ) : null}
                {showPaneHide &&
                  (compactHeader ? (
                    <PaneHideButton
                      pane="file"
                      className={COMPACT_HEADER_BUTTON_CLASS}
                      iconSize={COMPACT_ICON_SIZE}
                    />
                  ) : (
                    <PaneHideButton
                      pane="file"
                      className={WORKSPACE_HEADER_ICON_BUTTON_NARROW_CLASS}
                    />
                  ))}
              </>
            ) : undefined
          }
        >
          {/* 栏窄时按钮缩小、次要按钮收进「更多」、图标隐藏，宽度让给项目名；仍放不下就省略号截断，悬停看全路径（U-14）。 */}
          {titleIcon ? <span className="hidden shrink-0 @[280px]:flex">{titleIcon}</span> : null}
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="min-w-0 truncate text-body font-medium text-fg" title={titleTooltip}>
              {title}
            </span>
            {/* 面板够宽才露出路径，阈值交给容器查询：拖分隔条时宽度逐帧变化，放在 JS 里
                测量会在阈值附近反复触发整面板重渲，路径也跟着来回出现 / 消失。 */}
            {titlePath ? (
              <span
                className="hidden min-w-0 flex-1 truncate text-body leading-tight text-fg-muted @[360px]:block"
                title={titleTooltip}
              >
                {titlePath}
              </span>
            ) : null}
          </div>
        </WorkspaceHeader>

        <div
          ref={listRef}
          {...{ [TREE_LIST_ATTR]: "" }}
          className={`sd-hover-scroll sd-pane-scroll relative min-h-0 flex-1 overflow-y-auto py-1 ${listClassName ?? ""}`}
          onContextMenu={onListContextMenu}
        >
          {loading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 size={16} className="animate-spin text-fg-muted" />
            </div>
          ) : error ? (
            <p className="px-3 py-2 text-body text-danger">{error}</p>
          ) : empty ? (
            <p className="px-3 py-2 text-body text-fg-muted">{emptyLabel}</p>
          ) : (
            tree
          )}
          {listOverlay}
        </div>

        {footer}
      </div>
      {contextMenu}
      {modalSlots}
    </>
  );
}
