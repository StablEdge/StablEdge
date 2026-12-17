/**
 * 只读备注条：当前命中落在备注里时，在编辑区下面占一块位置显示本页备注（最多约 4 行，超出可滚），
 * 命中照常高亮。跳回幻灯片上的命中就收起。编辑备注不在本次范围。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StickyNote } from "../../../shared/ui/icons";
import { OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX } from "../constants";
import { resolveParagraphRanges } from "../officeFindDom";
import { useOfficeFindPainter, type OfficeFindResolver } from "../useOfficeFindPainter";
import { PPTX_FIND_AREA } from "./pptxFindMatches";
import type { PptxFindController } from "./usePptxFind";

const NOTES_PARAGRAPH_ATTR = "data-office-find-notes-paragraph";
const NOTES_ICON_SIZE = 13;
const BAR_CLASS = "shrink-0 border-t border-line bg-surface px-3.5 pb-2.5 pt-2";
const BODY_CLASS =
  "mt-1 max-h-[6.8em] select-text overflow-y-auto text-body leading-[1.7] text-fg-secondary";

interface PptxFindNotesBarProps {
  find: PptxFindController;
  slideIndex: number;
  ownerKey: string;
}

export function PptxFindNotesBar({ find, slideIndex, ownerKey }: PptxFindNotesBarProps) {
  const { t } = useTranslation("editor");
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const { settled, result, current } = find;
  const visible =
    find.open && current?.area === PPTX_FIND_AREA.NOTES && current.slideIndex === slideIndex;
  const paragraphs = find.notesOf(slideIndex);

  const resolve = useMemo<OfficeFindResolver | null>(() => {
    if (!visible || !settled) return null;
    const refs = result.matches.filter(
      (match) => match.slideIndex === slideIndex && match.area === PPTX_FIND_AREA.NOTES,
    );
    return (container) =>
      resolveParagraphRanges(
        refs,
        current,
        (key) => container.querySelector(`[${NOTES_PARAGRAPH_ATTR}="${key}"]`),
        settled.query,
        settled.options,
      );
  }, [visible, settled, result, current, slideIndex]);

  useOfficeFindPainter(
    `${OFFICE_FIND_HIGHLIGHT_OWNER_PREFIX}${ownerKey}:notes`,
    visible ? body : null,
    resolve,
    find.revealNonce,
  );

  if (!visible) return null;
  return (
    <section
      data-testid="pptx-find-notes"
      aria-label={t("office.find.notesTitle", { index: slideIndex + 1 })}
      className={BAR_CLASS}
    >
      <div className="flex items-center gap-1.5 text-caption text-fg-muted">
        <StickyNote size={NOTES_ICON_SIZE} aria-hidden="true" />
        {t("office.find.notesTitle", { index: slideIndex + 1 })}
        <span className="rounded bg-surface-hover px-1.5 text-micro text-fg-subtle">
          {t("office.find.readOnly")}
        </span>
      </div>
      <div ref={setBody} className={BODY_CLASS}>
        {paragraphs.map((text, index) => (
          <p
            key={index}
            {...{ [NOTES_PARAGRAPH_ATTR]: String(index) }}
            className="whitespace-pre-wrap"
          >
            {text}
          </p>
        ))}
      </div>
    </section>
  );
}
