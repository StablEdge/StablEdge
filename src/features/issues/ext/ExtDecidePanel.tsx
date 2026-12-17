/**
 * 外部审批详情右栏（S09–S17）：待你决定（同意 / 拒绝 + 接受为待办）、填拒绝原因（1–500 字必填，
 * 「确认拒绝」实心红）、只能去平台处理，以及各种结果屏（见 `ExtDecideResults`）。按钮本身就是确认，
 * 不再弹审批卡；调用 `issue_ext_decide(via=detail_button)` 由 `useExtItem` 做。
 */
import { Check, ExternalLink, X } from "../../../shared/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EXT_REASON_MAX, isReasonValid, reasonLength } from "../../../entities/issues/extSource";
import type { ExtItemDetail } from "../../../generated/commands";
import { EXT_DECISION } from "../../../platform/issueExt";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import {
  CHAT_BUTTON_DANGER_SOLID_CLASS,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import { ISSUE_I18N_NS } from "../constants";
import {
  ExtAlreadyHandledView,
  ExtConflictView,
  ExtFailedView,
  ExtRunningView,
  ExtSucceededView,
  ExtUnconfirmedView,
} from "./ExtDecideResults";
import { openExtUrl } from "./openExtUrl";
import type { ExtItemController } from "./useExtItem";

const K = "issues.ext";
const HINT_CLASS = "text-caption text-fg-muted";
const REASON_ROWS = 4;

export interface ExtDecidePanelProps {
  detail: ExtItemDetail;
  controller: ExtItemController;
  /** 「接受为待办」：换成原有的接入表单；条目已不在待接受时不给。 */
  onLocalAccept?: () => void;
}

function ChooseView({
  onApprove,
  onReject,
  disabled,
}: {
  onApprove: () => void;
  onReject: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-2" data-testid="ext-decide-choose">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className={CHAT_BUTTON_PRIMARY_CLASS}
          disabled={disabled}
          onClick={onApprove}
        >
          <Check size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
          {t(`${K}.decide.approve`)}
        </button>
        <button
          type="button"
          className={`${CHAT_BUTTON_SOFT_CLASS} text-danger`}
          disabled={disabled}
          onClick={onReject}
        >
          <X size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
          {t(`${K}.decide.reject`)}
        </button>
      </div>
      <p className={HINT_CLASS}>{t(`${K}.decide.rejectNeedsReason`)}</p>
    </div>
  );
}

function ReasonView({
  reason,
  onChange,
  onCancel,
  onConfirm,
}: {
  reason: string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const length = reasonLength(reason);
  const tooLong = length > EXT_REASON_MAX;
  return (
    <div className="space-y-2" data-testid="ext-decide-reason">
      <label className="block text-caption text-fg-muted" htmlFor="ext-reject-reason">
        {t(`${K}.decide.reasonLabel`)}
      </label>
      <textarea
        id="ext-reject-reason"
        rows={REASON_ROWS}
        autoFocus
        value={reason}
        onChange={(event) => onChange(event.target.value)}
        className={`${FIELD_TEXT_INPUT_CLASS} resize-none ${tooLong ? "border-danger" : ""}`}
      />
      <div className={`flex justify-between ${HINT_CLASS}`}>
        <span>{t(`${K}.decide.reasonHint`)}</span>
        <span className={tooLong ? "text-danger" : "tabular-nums"} data-testid="ext-reason-count">
          {t(`${K}.decide.reasonCount`, { n: length })}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className={CHAT_BUTTON_GHOST_CLASS} onClick={onCancel}>
          {t(`${K}.decide.cancel`)}
        </button>
        <button
          type="button"
          className={CHAT_BUTTON_DANGER_SOLID_CLASS}
          disabled={!isReasonValid(reason)}
          onClick={onConfirm}
          data-testid="ext-confirm-reject"
        >
          {t(`${K}.decide.confirmReject`)}
        </button>
      </div>
      <InlineAlert tone="neutral">{t(`${K}.decide.reasonEmpty`)}</InlineAlert>
    </div>
  );
}

function PlatformOnlyView({ url }: { url: string | null }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-3" data-testid="ext-decide-platform-only">
      <InlineAlert tone="info">{t(`${K}.decide.notDecidable`)}</InlineAlert>
      {url && (
        <button type="button" className={CHAT_BUTTON_PRIMARY_CLASS} onClick={() => openExtUrl(url)}>
          <ExternalLink size={CHAT_BUTTON_ICON_SIZE} aria-hidden />
          {t(`${K}.decide.goPlatform`)}
        </button>
      )}
    </div>
  );
}

function LocalAccept({ onLocalAccept }: { onLocalAccept?: () => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (!onLocalAccept) return null;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className={HINT_CLASS}>{t(`${K}.detail.local.hint`)}</p>
      <button type="button" className={CHAT_BUTTON_SOFT_CLASS} onClick={onLocalAccept}>
        {t(`${K}.detail.local.accept`)}
      </button>
    </div>
  );
}

export function ExtDecidePanel({ detail, controller, onLocalAccept }: ExtDecidePanelProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const { view, setView, decide } = controller;
  const [reason, setReason] = useState("");
  const approve = () => void decide(EXT_DECISION.APPROVE, null);
  const reject = () => void decide(EXT_DECISION.REJECT, reason.trim());
  const toReason = () => setView({ kind: "reason" });
  const kind = view?.kind ?? "choose";
  const title = kind === "reason" ? `${K}.decide.rejectTitle` : `${K}.decide.title`;
  return (
    <div className="space-y-3 p-5" data-testid="ext-decide-panel" data-view={kind}>
      <h4 className="text-body font-semibold text-fg">{t(title)}</h4>
      {kind === "choose" && <p className={HINT_CLASS}>{t(`${K}.decide.asYou`)}</p>}
      {(!view || view.kind === "choose") && (
        <ChooseView onApprove={approve} onReject={toReason} disabled={!view} />
      )}
      {view?.kind === "reason" && (
        <ReasonView
          reason={reason}
          onChange={setReason}
          onCancel={() => setView({ kind: "choose" })}
          onConfirm={reject}
        />
      )}
      {view?.kind === "platformOnly" && <PlatformOnlyView url={detail.url} />}
      {view?.kind === "running" && <ExtRunningView decision={view.decision} />}
      {view?.kind === "succeeded" && <ExtSucceededView decision={view.decision} view={view.view} />}
      {view?.kind === "alreadyHandled" && (
        <ExtAlreadyHandledView decision={view.decision} url={detail.url} />
      )}
      {view?.kind === "failed" && (
        <ExtFailedView
          decision={view.decision}
          code={view.code}
          onRetry={
            view.decision !== EXT_DECISION.REJECT
              ? approve
              : isReasonValid(reason)
                ? reject
                : toReason
          }
          onSwitchReject={toReason}
        />
      )}
      {view?.kind === "unconfirmed" && <ExtUnconfirmedView url={detail.url} />}
      {view?.kind === "conflict" && <ExtConflictView existing={view.existing} />}
      {(kind === "choose" || kind === "succeeded" || kind === "platformOnly") && (
        <LocalAccept onLocalAccept={onLocalAccept} />
      )}
    </div>
  );
}
