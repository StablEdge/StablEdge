/**
 * PPT 替换行的状态和动作：「替换」和「全部替换」各是一次 history.edit（一步撤销），
 * 在 edit 拿到的最新模型上重新数命中再换。备注只读，不替换。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PptxModel } from "../../../components/editor/office/pptx/model/pptxModel";
import type { OfficeFindReplaceProps } from "../OfficeFindReplaceRow";
import { findMatchOffsets } from "../officeFindMatch";
import type { OfficeFindQuery } from "../useOfficeFindState";
import { PPTX_FIND_AREA, type PptxFindMatch } from "./pptxFindMatches";
import { replaceAllPptxMatches, replacePptxMatch } from "./pptxReplace";

export type PptxFindEdit = (slideIndex: number, change: (model: PptxModel) => PptxModel) => void;

interface UsePptxReplaceOptions {
  edit: PptxFindEdit | undefined;
  settled: OfficeFindQuery | null;
  current: PptxFindMatch | null;
  currentIndex: number;
  hasMatches: boolean;
  busy: boolean;
  /** 没有当前命中时「全部替换」记在哪一页（撤销时翻到这页）。 */
  fallbackSlide: number;
  /** 替换了当前一个：重数完要定到的序号。 */
  onReplacedOne: (nextIndex: number) => void;
}

export interface PptxReplaceController {
  /** 交给查找条的替换属性；没有 edit 时为 null（查找条就不显示替换开关）。 */
  props: OfficeFindReplaceProps | null;
  /** 展开替换行（Ctrl+H）。 */
  expand: () => void;
}

export function usePptxReplace({
  edit,
  settled,
  current,
  currentIndex,
  hasMatches,
  busy,
  fallbackSlide,
  onReplacedOne,
}: UsePptxReplaceOptions): PptxReplaceController {
  const { t } = useTranslation("editor");
  const [expanded, setExpanded] = useState(false);
  const [value, setValue] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // 换了查找词、替换词或关掉查找条：上一次的结果提示作废。
  useEffect(() => setNotice(null), [settled, value]);

  const onToggleExpanded = useCallback(() => setExpanded((open) => !open), []);
  const expand = useCallback(() => setExpanded(true), []);
  const inNotes = current?.area === PPTX_FIND_AREA.NOTES;
  const canReplace = !!edit && !!settled && !!current && !inNotes && !busy;
  const canReplaceAll = !!edit && !!settled && hasMatches && !busy;

  const onReplace = useCallback(() => {
    if (!edit || !settled || !current || current.area !== PPTX_FIND_AREA.SLIDE || busy) return;
    let changed = false;
    edit(current.slideIndex, (model) => {
      const next = replacePptxMatch(model, current, { ...settled, replacement: value });
      changed = next !== model;
      return next;
    });
    if (!changed) return;
    // 替换词里还含查找词时跳过它们，否则会停在刚换上的字上。
    const inserted = findMatchOffsets(value, settled.query, settled.options).length;
    onReplacedOne(currentIndex + inserted);
  }, [edit, settled, current, busy, value, currentIndex, onReplacedOne]);

  const onReplaceAll = useCallback(() => {
    if (!edit || !settled || busy) return;
    let count = 0;
    edit(current?.slideIndex ?? fallbackSlide, (model) => {
      const result = replaceAllPptxMatches(model, { ...settled, replacement: value });
      count = result.count;
      return result.model;
    });
    setNotice(
      count > 0 ? t("office.find.replacedCount", { count }) : t("office.find.replaceNotesReadOnly"),
    );
  }, [edit, settled, busy, current, fallbackSlide, value, t]);

  if (!edit) return { props: null, expand };
  const props: OfficeFindReplaceProps = {
    expanded,
    onToggleExpanded,
    value,
    onValueChange: setValue,
    onReplace,
    onReplaceAll,
    canReplace,
    canReplaceAll,
    replaceDisabledReason: inNotes ? t("office.find.replaceNotesReadOnly") : null,
    notice,
  };
  return { props, expand };
}
