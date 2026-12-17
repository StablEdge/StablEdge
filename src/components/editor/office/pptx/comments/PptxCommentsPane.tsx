import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { ActionButton } from "../../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../../shared/ui/actionButtonConstants";
import { PptxCommentCard } from "./PptxCommentCard";
import { PptxCommentInput } from "./PptxCommentInput";
import {
  PPTX_COMMENT_DATA_ATTR,
  PPTX_COMMENT_FORMAT,
  PPTX_COMMENT_NEW_FORMAT,
  PPTX_COMMENT_PANE_WIDTH_PX,
  PPTX_COMMENT_SCOPE,
} from "./pptxCommentConstants";
import { usePptxComments } from "./pptxCommentsHook";
import type { PptxCommentThread } from "./pptxCommentTypes";

const NOTICE_TONE_CLASS = { success: "text-success", error: "text-danger" } as const;

/** 按坐标从上到下、从左到右排（「全部页」先按页）。 */
function byPosition(a: PptxCommentThread, b: PptxCommentThread): number {
  return a.slideIndex - b.slideIndex || a.root.yEmu - b.root.yEmu || a.root.xEmu - b.root.xEmu;
}

/** 写经典格式时的栏底说明：文件已是经典格式，或没有批注、新批注默认写经典格式。 */
function usesLegacy(format: string): boolean {
  if (format === PPTX_COMMENT_FORMAT.LEGACY) return true;
  return (
    format === PPTX_COMMENT_FORMAT.NONE && PPTX_COMMENT_NEW_FORMAT === PPTX_COMMENT_FORMAT.LEGACY
  );
}

/** 右侧批注栏：标题行（本页 N / 全部页）、新建输入框、卡片列表、写入提示、格式说明。 */
export function PptxCommentsPane() {
  const { t } = useTranslation("editor");
  const ctx = usePptxComments();
  const listRef = useRef<HTMLDivElement>(null);
  const activeId = ctx?.activeId ?? null;

  useEffect(() => {
    if (!activeId) return;
    const card = listRef.current?.querySelector(
      `[${PPTX_COMMENT_DATA_ATTR.THREAD}="${CSS.escape(activeId)}"]`,
    );
    card?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  if (!ctx || !ctx.visible) return null;
  const all = ctx.scope === PPTX_COMMENT_SCOPE.ALL;
  const threads = [...ctx.listed].sort(byPosition);
  const editing = ctx.editing;

  return (
    <aside
      aria-label={t("office.pptx.comments.title")}
      className="flex h-full shrink-0 flex-col border-l border-line bg-surface"
      style={{ width: PPTX_COMMENT_PANE_WIDTH_PX }}
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2 text-caption">
        <span className="min-w-0 flex-1 truncate font-medium">
          {all
            ? t("office.pptx.comments.titleAll", { count: threads.length })
            : t("office.pptx.comments.titleSlide", { count: threads.length })}
        </span>
        <ActionButton
          variant={ACTION_BUTTON_VARIANT.GHOST}
          aria-pressed={all}
          onClick={() => ctx.setScope(all ? PPTX_COMMENT_SCOPE.SLIDE : PPTX_COMMENT_SCOPE.ALL)}
        >
          {all ? t("office.pptx.comments.scopeSlide") : t("office.pptx.comments.scopeAll")}
        </ActionButton>
      </header>
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {editing && ctx.composing ? (
          <div className="rounded-md border border-brand-border bg-surface-elevated p-2">
            <PptxCommentInput
              busy={editing.busy}
              label={t("office.pptx.comments.newPlaceholder")}
              submitLabel={t("office.pptx.comments.submitNew")}
              onSubmit={ctx.addComment}
              onCancel={ctx.cancelComposing}
            />
          </div>
        ) : null}
        {threads.length === 0 && !ctx.composing ? (
          <p className="px-1 py-4 text-center text-caption text-fg-muted">
            {all ? t("office.pptx.comments.emptyAll") : t("office.pptx.comments.emptySlide")}
          </p>
        ) : null}
        {threads.map((thread) => (
          <PptxCommentCard
            key={`${thread.slideIndex}:${thread.id}`}
            thread={thread}
            showSlide={all}
          />
        ))}
      </div>
      {editing?.notice ? (
        <p
          role="status"
          className={`px-3 py-1.5 text-caption ${NOTICE_TONE_CLASS[editing.notice.tone]}`}
        >
          {editing.notice.text}
        </p>
      ) : null}
      {usesLegacy(ctx.format) ? (
        <footer className="border-t border-line px-3 py-2 text-caption text-fg-muted">
          {t("office.pptx.comments.legacyHint")}
        </footer>
      ) : null}
    </aside>
  );
}
