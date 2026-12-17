/**
 * 外部审批详情右栏的结果屏（S12–S17）：执行中、已生效（含未实名审计提示）、已被他人处理、
 * 失败（重试 / 改为拒绝）、结果未确认（不给重试，Q11-A）、已有另一个决定（打开那张卡片）。
 */
import { ExternalLink, MessageSquare, RotateCw } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { EXT_AUDIT_STATE, EXT_DECISION_STATE } from "../../../entities/issues/extSource";
import type { ExtDecisionView } from "../../../generated/commands";
import { EXT_DECIDE_VIA, EXT_DECISION, type ExtDecision } from "../../../platform/issueExt";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import {
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { TEAM_BILLING } from "../../../flavor/teamBilling";
import { openPeerThread } from "../../peer-inbox/peerMessages";
import { ISSUE_I18N_NS } from "../constants";
import {
  DecisionByLine,
  ExtDecisionRecord,
  ExtDecisionStateTag,
  EXT_RECORD_CARD_CLASS,
} from "./ExtDecisionRecord";
import { extFailureReasonKey, toDecision } from "./extDecideModel";
import { openExtUrl } from "./openExtUrl";

const { RealNameWebButton } = TEAM_BILLING;

const K = "issues.ext";
const HINT_CLASS = "text-caption text-fg-muted";
const isReject = (decision: ExtDecision) => decision === EXT_DECISION.REJECT;

export function ExtRunningView({ decision }: { decision: ExtDecision }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className={EXT_RECORD_CARD_CLASS} data-testid="ext-decide-running">
      <div className="flex items-center gap-2 font-medium text-info">
        <RingSpinner />
        {t(isReject(decision) ? `${K}.decide.running.reject` : `${K}.decide.running.approve`)}
      </div>
      <div className="text-fg-muted">{t(`${K}.decide.runningHint`)}</div>
    </div>
  );
}

export function ExtSucceededView({
  decision,
  view,
}: {
  decision: ExtDecision;
  view: ExtDecisionView | null;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const blocked = view?.auditState === EXT_AUDIT_STATE.BLOCKED_REAL_NAME;
  return (
    <div className="space-y-3" data-testid="ext-decide-succeeded">
      <div className={EXT_RECORD_CARD_CLASS}>
        <div className="flex items-center gap-2">
          <ExtDecisionStateTag state={EXT_DECISION_STATE.SUCCEEDED} decision={decision} />
          <span className="text-fg-muted">{t(`${K}.decide.effective`)}</span>
        </div>
        <DecisionByLine view={view} />
      </div>
      {blocked ? (
        <InlineAlert tone="warning" actions={<RealNameWebButton />}>
          <div className="font-medium">{t(`${K}.audit.realname.title`)}</div>
          <div>{t(`${K}.audit.realname.body`)}</div>
        </InlineAlert>
      ) : (
        <p className={HINT_CLASS}>{t(`${K}.decide.collapseHint`)}</p>
      )}
    </div>
  );
}

export function PlatformButton({ url, labelKey }: { url: string | null; labelKey: string }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!url) return null;
  return (
    <button type="button" className={CHAT_BUTTON_SOFT_CLASS} onClick={() => openExtUrl(url)}>
      <ExternalLink size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
      {t(labelKey)}
    </button>
  );
}

export function ExtAlreadyHandledView({
  decision,
  url,
}: {
  decision: ExtDecision;
  url: string | null;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-3" data-testid="ext-decide-already-handled">
      <InlineAlert tone="neutral">
        {t(isReject(decision) ? `${K}.decide.alreadyHandledReject` : `${K}.decide.alreadyHandled`)}
      </InlineAlert>
      <PlatformButton url={url} labelKey={`${K}.decide.viewOnPlatform`} />
    </div>
  );
}

export function ExtFailedView({
  decision,
  code,
  onRetry,
  onSwitchReject,
}: {
  decision: ExtDecision;
  code: string;
  onRetry: () => void;
  onSwitchReject: () => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const reject = isReject(decision);
  return (
    <div className="space-y-3" data-testid="ext-decide-failed">
      <InlineAlert tone="danger">
        <div className="font-medium">
          {t(reject ? `${K}.decide.failed.titleReject` : `${K}.decide.failed.title`)}
        </div>
        <div>{t(`${K}.decide.failed.body`, { reason: t(extFailureReasonKey(code)) })}</div>
        {code && <div className="font-mono text-micro">{code}</div>}
      </InlineAlert>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={CHAT_BUTTON_PRIMARY_CLASS} onClick={onRetry}>
          <RotateCw size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
          {t(reject ? `${K}.decide.retryReject` : `${K}.decide.retryApprove`)}
        </button>
        {!reject && (
          <button type="button" className={CHAT_BUTTON_SOFT_CLASS} onClick={onSwitchReject}>
            {t(`${K}.decide.switchReject`)}
          </button>
        )}
      </div>
    </div>
  );
}

export function ExtUnconfirmedView({ url }: { url: string | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-3" data-testid="ext-decide-unconfirmed">
      <InlineAlert tone="warning">
        <div className="font-medium">{t(`${K}.decide.unconfirmed.title`)}</div>
        <div>{t(`${K}.decide.unconfirmed.body`)}</div>
      </InlineAlert>
      <PlatformButton url={url} labelKey={`${K}.decide.viewOnPlatform`} />
    </div>
  );
}

export function ExtConflictView({ existing }: { existing: ExtDecisionView | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const threadId = existing?.via === EXT_DECIDE_VIA.AGENT_CARD ? existing.threadId : null;
  return (
    <div className="space-y-3" data-testid="ext-decide-conflict">
      <InlineAlert tone="warning">{t(`${K}.decide.conflict`)}</InlineAlert>
      {existing && <ExtDecisionRecord view={existing} decision={toDecision(existing.decision)} />}
      {threadId && (
        <button
          type="button"
          className={CHAT_BUTTON_SOFT_CLASS}
          onClick={() => void openPeerThread(threadId)}
        >
          <MessageSquare size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
          {t(`${K}.decide.openCard`)}
        </button>
      )}
      <p className={HINT_CLASS}>{t(`${K}.decide.conflictHint`)}</p>
    </div>
  );
}
