import { useTranslation } from "react-i18next";
import { OverlayPortal } from "../../../shared/ui/overlay";
import { POPOVER_Z_INDEX } from "../../../shared/ui/modalConstants";
import type { MarkdownAnnotation } from "./annotationFormat";
import { HOVER_CARD_FLIP_PX, REPLY_PREVIEW_CHARS } from "./constants";

function clip(text: string): string {
  return text.length > REPLY_PREVIEW_CHARS ? `${text.slice(0, REPLY_PREVIEW_CHARS)}…` : text;
}

/** 气泡与高亮之间的间距。 */
const CARD_GAP = 8;

interface AnnotationHoverCardProps {
  annotation: MarkdownAnnotation;
  rect: DOMRect;
  /** 气泡底部的操作提示（可编辑 / 只读文案不同）。 */
  hint: string;
}

/**
 * 鼠标停在高亮上时显示备注。不用 OverlayShell：它打开时会挂起原生浏览器视图，
 * 悬停频繁开关会让旁边的浏览器标签闪烁；气泡也不需要焦点与关闭交互。
 */
export function AnnotationHoverCard({ annotation, rect, hint }: AnnotationHoverCardProps) {
  const { t } = useTranslation("editor");
  const above = rect.top > HOVER_CARD_FLIP_PX;
  const lastReply = annotation.replies[annotation.replies.length - 1];
  return (
    <OverlayPortal>
      <div
        role="tooltip"
        className={`pointer-events-none fixed max-w-xs -translate-x-1/2 rounded-lg border border-line bg-surface px-3 py-2 text-caption text-fg shadow-lg ${
          above ? "-translate-y-full" : ""
        }`}
        style={{
          top: above ? rect.top - CARD_GAP : rect.bottom + CARD_GAP,
          left: rect.left + rect.width / 2,
          zIndex: POPOVER_Z_INDEX,
        }}
      >
        <p className="whitespace-pre-wrap">{annotation.note || t("annotations.noNote")}</p>
        {lastReply && (
          <p className="mt-1.5 whitespace-pre-wrap border-l-2 border-brand-500 pl-2 text-fg-secondary">
            <span className="text-fg-subtle">
              {t(
                lastReply.role === "agent" ? "annotations.thread.agent" : "annotations.thread.user",
              )}
              {t("annotations.thread.separator")}
            </span>
            {clip(lastReply.text)}
          </p>
        )}
        <p className="mt-1 text-micro text-fg-subtle">{hint}</p>
      </div>
    </OverlayPortal>
  );
}
