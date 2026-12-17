/**
 * 查看器版式（查看态与编辑态共用）：顶部文件名行 + 舞台 + 工具栏行。
 * 工具栏行与舞台是同一列里的相邻两行，`MEDIA_TOOLBAR_PLACEMENT` 决定它在舞台下方还是上方；
 * 舞台只占剩余高度，所以图片尺寸、缩放、旋转、切图都不会挪动工具栏，工具栏也不压图。
 * 三行的空白都挂遮罩处理（点击关闭）；工具栏本身不挂，点工具栏不会关。
 */
import type { MouseEvent, ReactNode } from "react";
import { MEDIA_TOOLBAR_PLACEMENT, type MediaToolbarPlacement } from "./mediaViewerConstants";
import {
  MEDIA_STAGE_CLASS,
  MEDIA_TITLE_ROW_CLASS,
  mediaToolbarRowClass,
} from "./mediaViewerLayout";
import type { BackdropDismissHandlers } from "./useBackdropDismiss";
import { useHeldToolbarLift } from "./useHeldToolbarLift";

export interface MediaViewerFrameProps {
  /** 文件名行的内容：只放文字。 */
  title: ReactNode;
  stage: ReactNode;
  /** 工具栏本体（`MediaToolbar`）。 */
  toolbar: ReactNode;
  backdrop?: BackdropDismissHandlers;
  /** 舞台上的右键处理（查看态弹媒体菜单）。 */
  onStageContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  placement?: MediaToolbarPlacement;
  /**
   * 工具栏行上移的像素（只在底部放置时生效）：小图时贴在图片下缘之下；0 表示停在底部固定位置。
   * 用 transform 而不改布局：舞台高度不变，图片适配尺寸也就不会反过来变化、形成振荡。
   * 指针在工具栏行上时保持不动（`useHeldToolbarLift`），连点缩放按钮不会点空。
   */
  toolbarLift?: number;
  /** 最底下的一行（生图的提示词说明）：在工具栏行之下，舞台把它的高度让出去。 */
  footer?: ReactNode;
}

export function MediaViewerFrame({
  title,
  stage,
  toolbar,
  backdrop,
  onStageContextMenu,
  placement = MEDIA_TOOLBAR_PLACEMENT,
  toolbarLift = 0,
  footer,
}: MediaViewerFrameProps) {
  const held = useHeldToolbarLift(placement === "bottom" && toolbarLift > 0 ? toolbarLift : 0);
  const lift = held.lift;
  // 缩放组经 portal 放在工具栏里，它的右键事件会沿组件树冒到舞台；只响应舞台 DOM 内的右键。
  const stageContextMenu = onStageContextMenu
    ? (event: MouseEvent<HTMLDivElement>) => {
        if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
          onStageContextMenu(event);
        }
      }
    : undefined;
  const toolbarRow = (
    <div
      className={mediaToolbarRowClass(placement)}
      data-testid="media-toolbar-row"
      data-placement={placement}
      data-toolbar-lift={lift}
      style={lift ? { transform: `translateY(-${lift}px)` } : undefined}
      {...backdrop}
      {...held.handlers}
    >
      {toolbar}
    </div>
  );
  return (
    <>
      <div className={MEDIA_TITLE_ROW_CLASS} data-testid="media-viewer-title" {...backdrop}>
        {title}
      </div>
      {placement === "top" && toolbarRow}
      <div
        className={MEDIA_STAGE_CLASS}
        data-testid="media-viewer-stage"
        {...backdrop}
        onContextMenu={stageContextMenu}
      >
        {stage}
      </div>
      {placement === "bottom" && toolbarRow}
      {footer}
    </>
  );
}
