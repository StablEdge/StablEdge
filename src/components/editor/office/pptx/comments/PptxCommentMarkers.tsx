import { useTranslation } from "react-i18next";

import { PPTX_CANVAS_CONTROL_ATTR } from "../editing/pptxMarquee";
import { PPTX_COMMENT_DATA_ATTR, PPTX_COMMENT_MARKER_PX } from "./pptxCommentConstants";
import { usePptxComments } from "./pptxCommentsHook";

const PERCENT = 100;
const ACTIVE_SCALE = 1.2;
const INITIALS_MAX = 2;
const LAYER_CLASS = "pointer-events-none absolute inset-0 z-10";
const MARKER_CLASS =
  "pointer-events-auto absolute flex items-center justify-center rounded-full rounded-bl-none text-micro font-semibold text-white shadow-md ring-2 ring-surface transition-transform";
const MARKER_ACTIVE_CLASS = "z-10 ring-brand-border";

/**
 * 画布上的批注标记层：叠在幻灯片画面上（父元素需 relative，尺寸与幻灯片一致），
 * 坐标按幻灯片宽高的百分比定位，随缩放自动跟随；标记本身固定像素大小。
 * 每串未解决的批注一个标记（同 PowerPoint，已解决的不画），底色为作者色、写作者缩写。
 */
export function PptxCommentMarkers({ slideIndex }: { slideIndex: number }) {
  const { t } = useTranslation("editor");
  const ctx = usePptxComments();
  if (!ctx || !ctx.visible || !ctx.slideWidthEmu || !ctx.slideHeightEmu) return null;
  const threads = (ctx.threadsBySlide[slideIndex] ?? []).filter((thread) => !thread.resolved);
  if (threads.length === 0) return null;

  return (
    <div className={LAYER_CLASS}>
      {threads.map((thread) => {
        const active = ctx.activeId === thread.id || ctx.hoverId === thread.id;
        const author = thread.root.author || t("office.pptx.comments.unknownAuthor");
        const initials = (thread.root.initials || author).slice(0, INITIALS_MAX).toUpperCase();
        return (
          <button
            key={thread.id}
            type="button"
            {...{ [PPTX_COMMENT_DATA_ATTR.MARKER]: thread.id, [PPTX_CANVAS_CONTROL_ATTR]: "" }}
            aria-label={t("office.pptx.comments.markerLabel", { author })}
            title={author}
            className={`${MARKER_CLASS} ${active ? MARKER_ACTIVE_CLASS : ""}`}
            style={{
              left: `${(thread.root.xEmu / ctx.slideWidthEmu) * PERCENT}%`,
              top: `${(thread.root.yEmu / ctx.slideHeightEmu) * PERCENT}%`,
              width: PPTX_COMMENT_MARKER_PX,
              height: PPTX_COMMENT_MARKER_PX,
              backgroundColor: ctx.colorOf(thread.root.author),
              transform: active ? `scale(${ACTIVE_SCALE})` : undefined,
            }}
            // 不让点击落到画布上（会清空选区 / 进入文字编辑）。
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              ctx.selectThread(thread);
            }}
            onMouseEnter={() => ctx.setHoverId(thread.id)}
            onMouseLeave={() => ctx.setHoverId(null)}
          >
            {initials}
          </button>
        );
      })}
    </div>
  );
}
