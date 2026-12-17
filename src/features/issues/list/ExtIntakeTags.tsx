/**
 * 外部来源（0.4.6 P8）待接受行上的附加标签和一句提示（S07 / S08）：
 * - 待处理行：审批 / 合并请求标「待你审批 / 待你审查」，不能代办的再标「需在平台处理」；
 * - 宿主收起的行：标收起原因（已被替换 / 已结束 / 你已同意 / 你已拒绝 / 已被他人处理）；
 * - 提示行：发起人 / 作者 + 截止；本人拒绝的写何时拒绝和原因；宿主收起的写收起说明。
 * 行内不放同意 / 拒绝（Q5-A），点行打开详情。非外部来源两样都不画。
 */
import type { TFunction } from "i18next";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import {
  DECIDED_BY,
  extKindKey,
  extOf,
  isDecisionKind,
  voidedReasonKey,
} from "../../../entities/issues/extSource";
import { formatDateTime, getLocale } from "../../../i18n";
import { DATA_LIST_CELL_HINT_CLASS } from "../../../shared/ui/dataList";
import { ToneTag, type ToneTagTone } from "../../../shared/ui/ToneTag";
import { ISSUE_I18N_NS } from "../constants";
import { formatDueAbsolute } from "../assignee/dueFormat";
import { needsDecidedDetail, useExtVoidedStore } from "./extVoidedStore";

const K = "issues.ext";
const SEPARATOR = " · ";
const AT_FORMAT: Intl.DateTimeFormatOptions = {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};

const VOIDED_TONE: Readonly<Record<string, ToneTagTone>> = {
  "ext_decided.approve": "success",
  "ext_decided.reject": "danger",
};

/** 宿主收起行的说明键后缀；`ext_decided` 的细分还没读到时为 null（先不画）。 */
function useVoidedKey(item: IntakeItem): string | null {
  const lazy = needsDecidedDetail(item);
  const detail = useExtVoidedStore((state) => (lazy ? state.decided[item.id] : undefined));
  useEffect(() => {
    if (lazy) void useExtVoidedStore.getState().loadDecided(item.id);
  }, [lazy, item.id]);
  if (item.decidedBy !== DECIDED_BY.HOST) return null;
  if (lazy && !detail) return null;
  return voidedReasonKey(item.decisionReason, detail?.kind ?? null);
}

/** 标题旁的外部标签；`RowSourceTags` 里挂一行。 */
export function ExtIntakeTags({ item }: { item: IntakeItem }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const ext = extOf(item);
  const voided = useVoidedKey(item);
  if (!ext) return null;
  if (voided) {
    return <ToneTag tone={VOIDED_TONE[voided] ?? "neutral"}>{t(`${K}.tag.${voided}`)}</ToneTag>;
  }
  if (item.state !== "pending") return null;
  return (
    <>
      {isDecisionKind(ext.kind) && (
        <ToneTag tone="info">{t(`${K}.kind.${extKindKey(ext.kind)}`)}</ToneTag>
      )}
      {!ext.decidable && isDecisionKind(ext.kind) && (
        <ToneTag tone="neutral">{t(`${K}.tag.platformOnly`)}</ToneTag>
      )}
    </>
  );
}

/** 本人拒绝的行：「11-27 16:20 拒绝 · 原因」。 */
function rejectedText(item: IntakeItem, t: TFunction<"pages">): string {
  const at = item.decidedAt ? formatDateTime(item.decidedAt, getLocale(), AT_FORMAT) : "";
  const reason = item.decisionReason?.trim();
  return reason ? t(`${K}.row.rejectedAt`, { at, reason }) : t(`${K}.row.rejectedAtOnly`, { at });
}

/** 待处理行：发起人 / 作者 / 来自 + 截止，有什么写什么。 */
function pendingText(item: IntakeItem, t: TFunction<"pages">): string {
  const ext = extOf(item);
  if (!ext) return "";
  const parts: string[] = [];
  if (ext.from) parts.push(t(`${K}.row.who.${extKindKey(ext.kind)}`, { from: ext.from }));
  if (ext.dueAt !== null && ext.dueAt !== undefined) {
    const due = formatDueAbsolute(ext.dueAt, Date.now(), getLocale());
    parts.push(t(`${K}.row.due`, { due }));
  }
  return parts.join(SEPARATOR);
}

/** 外部行的一句提示（`RowHintText` 里分流过来）。 */
export function ExtRowHint({ item }: { item: IntakeItem }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const voided = useVoidedKey(item);
  const detail = useExtVoidedStore((state) => state.decided[item.id]);
  let text = "";
  if (voided) text = t(`${K}.voided.${voided}`, { reason: detail?.reason ?? "" });
  else if (item.decidedBy === DECIDED_BY.USER && item.state === "rejected") {
    text = rejectedText(item, t);
  } else if (item.state === "pending") text = pendingText(item, t);
  if (!text) return null;
  return (
    <span className={DATA_LIST_CELL_HINT_CLASS} data-col="hint" title={text}>
      {text}
    </span>
  );
}
