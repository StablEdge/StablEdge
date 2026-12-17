/**
 * 一个已有的外部决定（S13 已同意、S16 冲突时的那个决定）：方向、状态、谁 · 何时 · 从哪里、原因。
 * 「从哪里」按 `via`：null 不显示（旧数据），`none` 是「直接执行（未经确认）」，`agent_card` 带对话名。
 */
import { useTranslation } from "react-i18next";
import { EXT_DECISION_STATE } from "../../../entities/issues/extSource";
import type { ExtDecisionView } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { EXT_DECIDE_VIA, EXT_DECISION, type ExtDecision } from "../../../platform/issueExt";
import { StatusTag, type StatusTagTone } from "../../../shared/ui/StatusTag";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { ISSUE_I18N_NS } from "../constants";

const K = "issues.ext";
const SEPARATOR = " · ";
const AT_FORMAT: Intl.DateTimeFormatOptions = {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};
export const EXT_RECORD_CARD_CLASS =
  "space-y-1.5 rounded-lg border border-line bg-surface px-3 py-2.5 text-caption";

const STATE_TONE: Readonly<Record<string, StatusTagTone>> = {
  [EXT_DECISION_STATE.RUNNING]: "run",
  [EXT_DECISION_STATE.SUCCEEDED]: "ok",
  [EXT_DECISION_STATE.ALREADY_HANDLED]: "off",
  [EXT_DECISION_STATE.FAILED]: "bad",
};

/** 状态标签的文案键：成功时按方向写「已同意 / 已拒绝」。 */
function stateKey(state: string, decision: ExtDecision): string {
  if (state === EXT_DECISION_STATE.SUCCEEDED) {
    return decision === EXT_DECISION.REJECT ? `${K}.state.rejected` : `${K}.state.approved`;
  }
  if (state === EXT_DECISION_STATE.RUNNING) return `${K}.state.running`;
  if (state === EXT_DECISION_STATE.ALREADY_HANDLED) return `${K}.state.already_handled`;
  return `${K}.state.failed`;
}

function useViaText(via: string | null, threadId: string | null): string | null {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const thread = usePeerThreadName(via === EXT_DECIDE_VIA.AGENT_CARD ? threadId : null);
  if (!via) return null;
  if (via === EXT_DECIDE_VIA.AGENT_CARD) {
    return t(`${K}.decide.via.agent_card`, { thread: thread.name });
  }
  if (via === EXT_DECIDE_VIA.DETAIL_BUTTON) return t(`${K}.decide.via.detail_button`);
  return t(`${K}.via.none`);
}

export function DecisionTag({ decision }: { decision: ExtDecision }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const reject = decision === EXT_DECISION.REJECT;
  return (
    <ToneTag tone={reject ? "danger" : "success"}>
      {t(reject ? `${K}.decide.reject` : `${K}.decide.approve`)}
    </ToneTag>
  );
}

export function ExtDecisionStateTag({ state, decision }: { state: string; decision: ExtDecision }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return <StatusTag tone={STATE_TONE[state] ?? "off"}>{t(stateKey(state, decision))}</StatusTag>;
}

/** 谁 · 何时 · 从哪里；没有决定记录（宿主还没回填）时只写「你」。 */
export function DecisionByLine({ view }: { view: ExtDecisionView | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const via = useViaText(view?.via ?? null, view?.threadId ?? null);
  const parts = [t(`${K}.decide.you`)];
  if (view?.decidedAt) parts.push(formatDateTime(view.decidedAt, getLocale(), AT_FORMAT));
  if (via) parts.push(via);
  return <div className="text-fg-muted">{parts.join(SEPARATOR)}</div>;
}

/** 冲突屏里已有的那个决定：方向 + 状态 + 谁何时从哪里 + 原因。 */
export function ExtDecisionRecord({
  view,
  decision,
}: {
  view: ExtDecisionView;
  decision: ExtDecision;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className={EXT_RECORD_CARD_CLASS} data-testid="ext-decision-record">
      <div className="flex flex-wrap items-center gap-1.5">
        <DecisionTag decision={decision} />
        <ExtDecisionStateTag state={view.state} decision={decision} />
      </div>
      <DecisionByLine view={view} />
      {view.reason && (
        <div className="break-words text-fg-secondary">
          {t(`${K}.decide.reasonPrefix`, { reason: view.reason })}
        </div>
      )}
    </div>
  );
}
