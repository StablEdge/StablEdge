import { useEffect, useState, type RefObject } from "react";
import { Check, ChevronDown, ChevronUp, X } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import type { DocxRevision } from "../../../../generated/commands";
import { ActionButton } from "../../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../../shared/ui/actionButtonConstants";
import type { DocxReviewEditing } from "./docxReviewContext";
import { revisionElement } from "./docxRevisionDom";

const ICON_SIZE = 14;
const ICON_BUTTON_CLASS = "px-1.5";
const CURRENT_ATTR = "data-docx-revision-current";
const CURRENT_CLASSES = ["rounded-sm", "ring-1", "ring-brand-border"];

interface DocxRevisionNavigatorProps {
  revisions: readonly DocxRevision[];
  editing: DocxReviewEditing;
  scrollRootRef: RefObject<HTMLElement | null>;
}

/**
 * 上一条 / 下一条修订 + 接受 / 拒绝当前条。当前条按文档顺序的下标记：接受或拒绝后列表变短，
 * 同一下标自然落到下一条；下标超出时退到最后一条。
 */
export function DocxRevisionNavigator({
  revisions,
  editing,
  scrollRootRef,
}: DocxRevisionNavigatorProps) {
  const { t } = useTranslation("editor");
  const [index, setIndex] = useState<number | null>(null);
  const total = revisions.length;
  const current = index === null || total === 0 ? null : Math.min(index, total - 1);
  const revision = current === null ? null : revisions[current];

  useEffect(() => {
    const root = scrollRootRef.current;
    root?.querySelectorAll(`[${CURRENT_ATTR}]`).forEach((el) => {
      el.removeAttribute(CURRENT_ATTR);
      el.classList.remove(...CURRENT_CLASSES);
    });
    if (!revision) return;
    const element = revisionElement(root, revision);
    element?.setAttribute(CURRENT_ATTR, "");
    element?.classList.add(...CURRENT_CLASSES);
    element?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [revision, scrollRootRef]);

  if (total === 0) return null;
  const go = (step: number) =>
    setIndex(current === null ? (step > 0 ? 0 : total - 1) : (current + step + total) % total);
  const act = (kind: "accept" | "reject") => {
    if (revision) void editing.run({ kind, revision });
  };

  return (
    <div className="flex items-center gap-1">
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        className={ICON_BUTTON_CLASS}
        aria-label={t("office.docx.review.previousRevision")}
        title={t("office.docx.review.previousRevision")}
        icon={<ChevronUp size={ICON_SIZE} aria-hidden />}
        onClick={() => go(-1)}
      />
      <span className="text-caption text-fg-muted" aria-live="polite">
        {current === null
          ? t("office.docx.review.revisionCount", { total })
          : t("office.docx.review.revisionPosition", { index: current + 1, total })}
      </span>
      <ActionButton
        variant={ACTION_BUTTON_VARIANT.GHOST}
        className={ICON_BUTTON_CLASS}
        aria-label={t("office.docx.review.nextRevision")}
        title={t("office.docx.review.nextRevision")}
        icon={<ChevronDown size={ICON_SIZE} aria-hidden />}
        onClick={() => go(1)}
      />
      {revision ? (
        <>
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
        </>
      ) : null}
    </div>
  );
}
