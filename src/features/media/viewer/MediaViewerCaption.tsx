/**
 * 查看器底部的说明区（Q-284）：只给带 `caption` 的生图结果显示，在工具栏行下方，不压图片、
 * 工具栏和左右箭头。第一行是模型（小号次要色，前置「模型」标签），下面是提示词全文：
 * 可选中复制，最多约 5 行高，超出在区域内滚动；右侧一个「复制提示词」小按钮。
 * 行的留白挂遮罩处理（点击关闭），说明框本身不挂，选字、滚动都不会关掉查看器。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "../../../components/Chat/messageText";
import { Check, Copy } from "../../../shared/ui/icons";
import { MEDIA_I18N_NS } from "./mediaViewerConstants";
import type { MediaCaption } from "./mediaViewerTypes";
import type { BackdropDismissHandlers } from "./useBackdropDismiss";

const COPY_ICON_SIZE = 14;
const COPIED_FEEDBACK_MS = 1500;

export const MEDIA_CAPTION_TEST_ID = "media-viewer-caption";
const ROW_CLASS = "flex shrink-0 justify-center px-4 pb-4";
const BOX_CLASS =
  "flex w-full max-w-3xl items-start gap-2 rounded-xl border border-line bg-surface-elevated/95 p-3 text-fg shadow-lg backdrop-blur";
/** 约 5 行（`text-caption` 行高）封顶，超出在框内滚动。 */
const PROMPT_CLASS =
  "max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-caption leading-relaxed select-text";
const COPY_BUTTON_CLASS =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg";

function useCopied(): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const mark = () => {
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };
  return [copied, mark];
}

export function MediaViewerCaption({
  caption,
  backdrop,
}: {
  caption: MediaCaption;
  backdrop?: BackdropDismissHandlers;
}) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const [copied, markCopied] = useCopied();
  const copyLabel = copied ? t("actions.copied") : t("mediaViewer.caption.copyPrompt");
  const copy = async () => {
    if (await copyText(caption.prompt)) markCopied();
  };
  return (
    <div className={ROW_CLASS} {...backdrop}>
      <section
        className={BOX_CLASS}
        data-testid={MEDIA_CAPTION_TEST_ID}
        aria-label={t("mediaViewer.caption.prompt")}
      >
        <div className="min-w-0 flex-1">
          {caption.model && (
            <div className="mb-1 flex min-w-0 items-center gap-1.5 text-micro text-fg-subtle">
              <span className="shrink-0">{t("mediaViewer.caption.model")}</span>
              <span className="truncate text-fg-muted" data-testid="media-viewer-caption-model">
                {caption.model}
              </span>
            </div>
          )}
          <div className={PROMPT_CLASS} data-testid="media-viewer-caption-prompt">
            {caption.prompt}
          </div>
        </div>
        <button
          type="button"
          className={COPY_BUTTON_CLASS}
          onClick={() => void copy()}
          title={copyLabel}
          aria-label={copyLabel}
          data-testid="media-viewer-caption-copy"
        >
          {copied ? (
            <Check size={COPY_ICON_SIZE} className="text-success" aria-hidden />
          ) : (
            <Copy size={COPY_ICON_SIZE} aria-hidden />
          )}
        </button>
      </section>
    </div>
  );
}
