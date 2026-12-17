import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check, X } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import type { DocxRevision, DocxRunRevisionKind } from "../../../../generated/commands";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { useOverlayBrowserAvoidance } from "../../../../shared/ui/overlay/browserAvoidance";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import { DOCX_REVISION_POPOVER_GAP_PX } from "../../constants";
import { useDocxReviewConfig } from "./docxReviewContext";

const ICON_SIZE = 14;
const REVISION_SELECTOR = "[data-docx-page] [data-docx-revision-id]";
const PARAGRAPH_SELECTOR = "[data-docx-para-id], [data-docx-block-id]";
const POPOVER_CLASS =
  "absolute z-10 flex max-w-72 flex-col gap-1.5 rounded-md border border-line bg-surface-elevated p-2 text-caption text-fg shadow-md";

interface OpenPopover {
  revision: DocxRevision;
  top: number;
  left: number;
}

/** 点到的页面修订元素 → 汇总项；编辑中的段落、本地未保存的修订不弹。 */
function revisionAt(
  target: EventTarget | null,
  revisionOf: (
    id: string,
    kind: string | null,
    paragraphId: string | null,
  ) => DocxRevision | undefined,
): { revision: DocxRevision; element: HTMLElement } | null {
  if (!(target instanceof Element)) return null;
  const element = target.closest<HTMLElement>(REVISION_SELECTOR);
  if (!element || element.closest('[contenteditable="true"]')) return null;
  const id = element.dataset.docxRevisionId;
  if (!id) return null;
  // 批注栏里的修订气泡不在段落里，自己带着所属段落（data-docx-revision-paragraph）。
  const paragraph = element.closest<HTMLElement>(PARAGRAPH_SELECTOR);
  const paragraphId =
    element.dataset.docxRevisionParagraph ??
    paragraph?.dataset.docxParaId ??
    paragraph?.dataset.docxBlockId ??
    null;
  const revision = revisionOf(id, element.dataset.docxRevision ?? null, paragraphId);
  return revision ? { revision, element } : null;
}

/**
 * 修订弹出框：带标记视图下点正文里的插入 / 删除文字（或批注栏里被删文字的气泡），在它下方弹出「接受 / 拒绝」。
 * 用事件委托挂在页面外层，不改 run 渲染；点别处或按 Esc 关闭。
 */
export function DocxRevisionClickLayer({ children }: { children: ReactNode }) {
  const { t } = useTranslation("editor");
  const review = useDocxReviewConfig();
  const editing = review.editing;
  const layerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<OpenPopover | null>(null);
  useOverlayBrowserAvoidance(Boolean(editing && open));

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const layer = layerRef.current;
    if (!editing || !layer) return;
    if (event.target instanceof Element && event.target.closest("[data-docx-revision-popover]")) {
      return;
    }
    const hit = revisionAt(event.target, editing.revisionOf);
    if (!hit) {
      setOpen(null);
      return;
    }
    const box = hit.element.getBoundingClientRect();
    const origin = layer.getBoundingClientRect();
    setOpen({
      revision: hit.revision,
      top: box.bottom - origin.top + DOCX_REVISION_POPOVER_GAP_PX,
      left: box.left - origin.left,
    });
  };

  const act = (kind: "accept" | "reject") => {
    if (!editing || !open) return;
    const revision = open.revision;
    setOpen(null);
    void editing.run({ kind, revision });
  };

  return (
    <div ref={layerRef} className="relative" onClick={onClick}>
      {children}
      {editing && open ? (
        <div
          data-docx-revision-popover=""
          role="dialog"
          aria-label={t("office.docx.review.revisionActions")}
          className={POPOVER_CLASS}
          style={{ top: open.top, left: open.left }}
        >
          <span className="text-fg-secondary">
            {review.describeRevision({
              kind: open.revision.kind as DocxRunRevisionKind,
              id: open.revision.id,
              author: open.revision.author,
            })}
          </span>
          <div className="flex gap-1.5">
            <ActionButton
              variant={ACTION_BUTTON_VARIANT.SOFT}
              disabled={editing.busy}
              icon={<Check size={ICON_SIZE} aria-hidden />}
              onClick={() => act("accept")}
            >
              {t("office.docx.review.accept")}
            </ActionButton>
            <ActionButton
              variant={ACTION_BUTTON_VARIANT.SOFT}
              disabled={editing.busy}
              icon={<X size={ICON_SIZE} aria-hidden />}
              onClick={() => act("reject")}
            >
              {t("office.docx.review.reject")}
            </ActionButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
