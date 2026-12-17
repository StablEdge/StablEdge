/**
 * 没显示出来的批注（视图不带标记、或这串已解决被折起）里的命中：在锚点同一高度、滚动区右侧弹出
 * 这一张只读批注卡，命中照常高亮。不改视图设置；跳到别的命中就收起。
 */
import { useEffect, useMemo, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX } from "../constants";
import { resolveParagraphRanges } from "../officeFindDom";
import { useOfficeFindPainter, type OfficeFindResolver } from "../useOfficeFindPainter";
import { commentText, cssId, type DocxHiddenCommentMatch } from "./docxFindScan";
import type { DocxFindController } from "./useDocxFind";

const COMMENT_ATTR = "data-office-find-comment";
const POPUP_CLASS = [
  "pointer-events-auto absolute right-6 z-30 w-[280px] max-h-[240px] overflow-y-auto",
  "rounded-md border border-brand bg-surface-elevated p-2 text-caption text-fg shadow-md",
].join(" ");
/** 卡片顶边离滚动区上下边的最小距离（上面要让出查找条）。 */
const POPUP_MIN_TOP_PX = 56;
const POPUP_BOTTOM_ROOM_PX = 120;

function useScrollTop(ref: RefObject<HTMLElement | null>, active: boolean) {
  const [view, setView] = useState({ top: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const update = () => setView({ top: element.scrollTop, height: element.clientHeight });
    update();
    element.addEventListener("scroll", update, { passive: true });
    return () => element.removeEventListener("scroll", update);
  }, [ref, active]);
  return view;
}

export function DocxFindCommentPopup({
  find,
  scrollRootRef,
  ownerKey,
}: {
  find: DocxFindController;
  scrollRootRef: RefObject<HTMLElement | null>;
  ownerKey: string;
}) {
  const { t } = useTranslation("editor");
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const { popupThread: thread, settled, scan } = find;
  const current = find.current?.kind === "hidden-comment" ? find.current : null;
  const view = useScrollTop(scrollRootRef, thread !== null);

  const resolve = useMemo<OfficeFindResolver | null>(() => {
    if (!thread || !settled || !current) return null;
    const refs = scan.matches.filter(
      (match): match is DocxHiddenCommentMatch =>
        match.kind === "hidden-comment" && match.threadId === thread.id,
    );
    return (container) =>
      resolveParagraphRanges(
        refs,
        refs.find(
          (ref) =>
            ref.paragraphKey === current.paragraphKey &&
            ref.ordinalInParagraph === current.ordinalInParagraph,
        ) ?? null,
        (key) => container.querySelector(`[${COMMENT_ATTR}="${cssId(key)}"]`),
        settled.query,
        settled.options,
      );
  }, [thread, settled, current, scan]);

  useOfficeFindPainter(
    `${OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX}${ownerKey}:docx-comment`,
    thread ? body : null,
    resolve,
    find.revealNonce,
  );

  if (!thread || !current) return null;
  const maxTop = Math.max(POPUP_MIN_TOP_PX, view.height - POPUP_BOTTOM_ROOM_PX);
  const top = Math.min(maxTop, Math.max(POPUP_MIN_TOP_PX, current.y - view.top));
  const authorOf = (author: string | undefined) =>
    author ? author : t("office.docx.review.unknownAuthor");
  return (
    <aside
      data-testid="docx-find-comment-popup"
      aria-label={t("office.find.location.comment")}
      className={POPUP_CLASS}
      style={{ top }}
    >
      <div ref={setBody} className="flex flex-col gap-2">
        {[thread.root, ...thread.replies].map((comment, index) => (
          <section key={comment.id} className={index > 0 ? "border-l border-line pl-2" : undefined}>
            <div className="truncate font-medium">{authorOf(comment.author)}</div>
            <p
              {...{ [COMMENT_ATTR]: comment.id }}
              className="mt-1 whitespace-pre-wrap break-words text-fg-secondary"
            >
              {commentText(comment)}
            </p>
          </section>
        ))}
      </div>
    </aside>
  );
}
