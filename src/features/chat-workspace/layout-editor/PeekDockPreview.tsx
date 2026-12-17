import { FileText } from "../../../shared/ui/icons";
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  PEEK_DOCK_SIDE,
  clampPeekDockRatio,
  type PeekDockSettings,
} from "../../chat-peek/peekDockPrefs";
import { peekMustOverlay, type BoardSize } from "./boardGeometry";
import { BoardSplitter } from "./BoardSplitter";
import {
  LAYOUT_EDITOR_ICON_SIZE,
  LAYOUT_KIND_DOT_CLASS,
  PEEK_PREVIEW_ENTER_OFFSET_PX,
  PEEK_PREVIEW_HEADER_CLASS,
  PEEK_PREVIEW_PANEL_CLASS,
  PEEK_PREVIEW_SLIDE_CLASS,
  PEEK_PREVIEW_TAG_CLASS,
  PEEK_PREVIEW_TRANSITION_CLASS,
  PEEK_SAMPLE_FILE_NAME,
  PEEK_TRIGGER_CLASS,
  PERCENT_SCALE,
} from "./constants";
import { TileSkeleton } from "./LayoutTileBoard";

/** 预览区域的标记：在它里面按下指针不算「失焦」。 */
export const LAYOUT_PEEK_ATTR = "data-layout-peek";

export interface PeekDockPreviewProps {
  open: boolean;
  settings: PeekDockSettings;
  /** 对话磁贴在画布上的尺寸，与换算比例一起判断是否要改成浮层。 */
  size: BoardSize;
  scaleX: number;
  tile: ReactNode;
  onBeginResize: () => void;
  onResize: (ratio: number) => void;
}

/**
 * 画布上的临时编辑器预览：从对话的左侧或右侧滑入，只与对话区分成两块，其它磁贴不动。
 *
 * 对话剩下的真实宽度低于最小宽度时改为浮在对话之上，与应用后的兜底行为一致。
 */
export function PeekDockPreview({
  open,
  settings,
  size,
  scaleX,
  tile,
  onBeginResize,
  onResize,
}: PeekDockPreviewProps) {
  const { t } = useTranslation("workspace");
  const zoneRef = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState(false);
  const isRight = settings.side === PEEK_DOCK_SIDE.RIGHT;
  const overlay = peekMustOverlay(size.width, scaleX, settings.ratio);
  const percent = Math.round(settings.ratio * PERCENT_SCALE);
  const offset = isRight ? PEEK_PREVIEW_ENTER_OFFSET_PX : -PEEK_PREVIEW_ENTER_OFFSET_PX;
  const motion = resizing ? "" : PEEK_PREVIEW_TRANSITION_CLASS;

  const ratioAt = (clientX: number): number | null => {
    const rect = zoneRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return null;
    const fromSide = isRight ? rect.right - clientX : clientX - rect.left;
    return clampPeekDockRatio(fromSide / rect.width);
  };

  const panel = (
    <div
      {...{ [LAYOUT_PEEK_ATTR]: "" }}
      aria-hidden={!open}
      className={`${PEEK_PREVIEW_PANEL_CLASS} ${motion} ${
        overlay ? `absolute inset-y-0 z-20 ${isRight ? "right-0" : "left-0"}` : "shrink-0"
      }`}
      style={
        overlay
          ? { width: open ? `${percent}%` : 0, opacity: open ? 1 : 0 }
          : { flexBasis: open ? `${percent}%` : 0, opacity: open ? 1 : 0 }
      }
    >
      <div
        className={`flex min-w-0 flex-1 flex-col ${PEEK_PREVIEW_SLIDE_CLASS}`}
        style={{ transform: open ? "none" : `translateX(${offset}px)` }}
      >
        <div className={PEEK_PREVIEW_HEADER_CLASS}>
          <span aria-hidden="true" className={LAYOUT_KIND_DOT_CLASS} />
          <span className="min-w-0 truncate">{PEEK_SAMPLE_FILE_NAME}</span>
          <span className={PEEK_PREVIEW_TAG_CLASS}>{t("layoutEditor.peekTag")}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3">
          <TileSkeleton />
          {overlay && (
            <p className="mt-auto text-caption text-fg-muted">{t("layoutEditor.peekOverlay")}</p>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div
      ref={zoneRef}
      className={`relative flex min-h-0 min-w-0 flex-1 ${isRight ? "flex-row-reverse" : "flex-row"}`}
    >
      {panel}
      {open && !overlay && (
        <div {...{ [LAYOUT_PEEK_ATTR]: "" }} className="flex">
          <BoardSplitter
            isRow
            valueNow={percent}
            ratioAt={(clientX) => ratioAt(clientX)}
            onBegin={onBeginResize}
            onChange={onResize}
            onActiveChange={setResizing}
            badge={(translate) => translate("layoutEditor.peekRatio", { percent })}
          />
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1">{tile}</div>
    </div>
  );
}

/** 对话磁贴内容：骨架 + 一枚示例文件，点它唤出临时编辑器。 */
export function ConversationPreviewBody({ onOpenFile }: { onOpenFile: () => void }) {
  const { t } = useTranslation("workspace");
  return (
    <>
      <TileSkeleton />
      <button
        type="button"
        {...{ [LAYOUT_PEEK_ATTR]: "" }}
        onClick={onOpenFile}
        title={t("layoutEditor.peekTrigger")}
        className={PEEK_TRIGGER_CLASS}
      >
        <FileText size={LAYOUT_EDITOR_ICON_SIZE} className="shrink-0" />
        <span className="truncate">{PEEK_SAMPLE_FILE_NAME}</span>
      </button>
    </>
  );
}
