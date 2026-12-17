/**
 * Word 替换行的状态和动作：走写回线交来的 DocxFindReplacing（模型层在最终版文字上重新数命中再换，
 * 每次调用一步撤销；直接改 / 修订模式、锁定、保护的口径同跨段编辑）。
 *
 * 「替换」只换正文顶层段落里、没碰到删除字的当前命中（段落 key + 段内第几个，见
 * docxMatchReplaceTarget）；页眉页脚、批注、表格、删除字里的命中置灰并说明原因。
 * 「全部替换」交给模型层整篇数，被跳过的处数和数到上限都在提示里说。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  DocxFindReplacing,
  DocxReplaceAllOutcome,
} from "../../office-docx/model/docxReplaceTypes";
import { DOCX_SELECTION_BLOCKED_KEY } from "../../office-docx/selection/docxSelectionBlocked";
import type { OfficeFindReplaceProps } from "../OfficeFindReplaceRow";
import { findMatchOffsets } from "../officeFindMatch";
import type { OfficeFindQuery } from "../useOfficeFindState";
import type { DocxFindMatch } from "./docxFindScan";
import { docxMatchReplaceBlocked, docxMatchReplaceTarget } from "./docxFindSelection";

interface UseDocxReplaceOptions {
  replacing: DocxFindReplacing | null;
  settled: OfficeFindQuery | null;
  current: DocxFindMatch | null;
  currentIndex: number;
  hasMatches: boolean;
  busy: boolean;
  /** 替换了当前一个：重数完要定到的序号。 */
  onReplacedOne: (nextIndex: number) => void;
}

export interface DocxReplaceController {
  /** 交给查找条的替换属性；没有替换口时为 null（查找条就不显示替换开关）。 */
  props: OfficeFindReplaceProps | null;
  /** 展开替换行（Ctrl+H）。 */
  expand: () => void;
}

/** 全部替换里被跳过的总处数（各拒绝码加起来）。 */
export function skippedTotal(outcome: DocxReplaceAllOutcome): number {
  return Object.values(outcome.skipped).reduce((sum, count) => sum + (count ?? 0), 0);
}

export function useDocxReplace({
  replacing,
  settled,
  current,
  currentIndex,
  hasMatches,
  busy,
  onReplacedOne,
}: UseDocxReplaceOptions): DocxReplaceController {
  const { t } = useTranslation("editor");
  const [expanded, setExpanded] = useState(false);
  const [value, setValue] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  // 换了查找词、替换词或关掉查找条：上一次的结果提示作废。
  useEffect(() => setNotice(null), [settled, value]);

  const onToggleExpanded = useCallback(() => setExpanded((open) => !open), []);
  const expand = useCallback(() => setExpanded(true), []);
  const blocked = current ? docxMatchReplaceBlocked(current, settled) : null;
  const ready = !!replacing && !!settled && !busy;
  const canReplace = ready && !!current && blocked === null;
  const canReplaceAll = ready && hasMatches;

  const onReplace = useCallback(() => {
    const target = docxMatchReplaceTarget(current, settled);
    if (!replacing || !settled || !target || busy) return;
    const outcome = replacing.replaceOne(target, { ...settled, replacement: value });
    // null = 正在写入（立即写入、保存）：这次不换，等写完再按。
    if (!outcome) return;
    if (!outcome.ok) {
      setNotice(t(DOCX_SELECTION_BLOCKED_KEY[outcome.code]));
      return;
    }
    // 替换词里还含查找词时跳过它们，否则会停在刚换上的字上。
    const inserted = findMatchOffsets(value, settled.query, settled.options).length;
    onReplacedOne(currentIndex + inserted);
  }, [replacing, settled, current, busy, value, currentIndex, onReplacedOne, t]);

  const onReplaceAll = useCallback(() => {
    if (!replacing || !settled || busy) return;
    const outcome = replacing.replaceAll({ ...settled, replacement: value });
    if (!outcome) return;
    const skipped = skippedTotal(outcome);
    const base =
      skipped > 0
        ? t("office.find.replacedSkipped", { count: outcome.replaced, skipped })
        : t("office.find.replacedCount", { count: outcome.replaced });
    setNotice(outcome.truncated ? `${base} ${t("office.find.replaceTruncated")}` : base);
  }, [replacing, settled, busy, value, t]);

  if (!replacing) return { props: null, expand };
  const props: OfficeFindReplaceProps = {
    expanded,
    onToggleExpanded,
    value,
    onValueChange: setValue,
    onReplace,
    onReplaceAll,
    canReplace,
    canReplaceAll,
    replaceDisabledReason: blocked ? t(DOCX_SELECTION_BLOCKED_KEY[blocked]) : null,
    notice,
  };
  return { props, expand };
}
