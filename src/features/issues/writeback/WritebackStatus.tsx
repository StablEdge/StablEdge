/**
 * 任务详情右栏「做完回写到」（Q175-D4）：回写目标、当前状态，以及本人能做的操作——
 * 有草稿时「确认回写」、发送失败时「重试」、其余时候「回复来源」。草稿第一次出现时
 * （验收通过 / 结束建了草稿）自动弹一次确认框。只对从待接入来的任务显示。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueRecord } from "../../../generated/commands";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { ISSUE_I18N_NS } from "../constants";
import { REPLY_TONE } from "../intake/constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { sourceI18nId } from "../platformSource";
import {
  WRITEBACK_EDITABLE_STATES,
  WRITEBACK_FAILED_STATE,
  WRITEBACK_I18N_PREFIX,
  WRITEBACK_IN_FLIGHT_STATES,
  WRITEBACK_META_CLASS,
  WRITEBACK_ROW_CLASS,
  WRITEBACK_SOURCE_KEY_PREFIX,
} from "./constants";
import { WritebackDialog } from "./WritebackDialog";
import { useWritebackStore } from "./writebackStore";

const LABEL_CLASS = "w-20 shrink-0 text-caption text-fg-muted";

export function WritebackStatus({ issue }: { issue: IssueRecord }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const view = useWritebackStore((state) => state.views[issue.id]);
  const dialogOpen = useWritebackStore((state) => state.dialogIssueId === issue.id);
  const prompted = useWritebackStore((state) =>
    view?.effectId ? state.prompted[view.effectId] === true : true,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const store = useWritebackStore.getState();
  const fromIntake = issue.intakeId !== null;

  useEffect(() => {
    if (!fromIntake) return;
    void useWritebackStore
      .getState()
      .load(issue.id)
      .catch(() => undefined);
  }, [fromIntake, issue.id, issue.updatedAt]);

  const state = view?.state ?? null;
  const effectId = view?.effectId ?? null;
  const draft = state !== null && WRITEBACK_EDITABLE_STATES.includes(state);
  useEffect(() => {
    if (draft && !prompted && effectId) useWritebackStore.getState().showDialog(issue.id, effectId);
  }, [draft, prompted, effectId, issue.id]);

  if (!fromIntake || !view) return null;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const inFlight = state !== null && WRITEBACK_IN_FLIGHT_STATES.includes(state);
  const failed = state === WRITEBACK_FAILED_STATE;
  const source = view.source ? t(`${WRITEBACK_SOURCE_KEY_PREFIX}${sourceI18nId(view.source)}`) : "";

  return (
    <div className="space-y-1" data-testid="writeback-status">
      <div className={WRITEBACK_ROW_CLASS}>
        <span className={LABEL_CLASS}>{t(`${WRITEBACK_I18N_PREFIX}.label`)}</span>
        <span className="min-w-0 break-all text-caption text-fg-secondary">
          {view.supported
            ? `${source} · ${view.target ?? ""}`
            : t(`${WRITEBACK_I18N_PREFIX}.unsupported`)}
        </span>
        {state && (
          <StatusTag tone={REPLY_TONE[state]}>
            {t(`${WRITEBACK_I18N_PREFIX}.state.${state}`, { count: view.attempts })}
          </StatusTag>
        )}
      </div>
      {failed && view.lastError && <p className={WRITEBACK_META_CLASS}>{view.lastError}</p>}
      {error !== null && (
        <p role="alert" className="break-words text-caption text-danger">
          {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
        </p>
      )}
      {view.supported && !inFlight && (
        <div className="flex flex-wrap gap-2">
          {failed && effectId ? (
            <>
              <ActionButton
                disabled={busy}
                data-testid="writeback-retry"
                onClick={() => void run(() => store.retry(effectId))}
              >
                {t(`${WRITEBACK_I18N_PREFIX}.retry`)}
              </ActionButton>
              <ActionButton
                variant="ghost"
                disabled={busy}
                data-testid="writeback-skip"
                onClick={() => void run(() => store.skip(effectId))}
              >
                {t(`${WRITEBACK_I18N_PREFIX}.skip`)}
              </ActionButton>
            </>
          ) : draft ? (
            <ActionButton
              disabled={busy}
              data-testid="writeback-confirm"
              onClick={() => store.showDialog(issue.id, effectId)}
            >
              {t(`${WRITEBACK_I18N_PREFIX}.confirm`)}
            </ActionButton>
          ) : (
            <ActionButton
              disabled={busy}
              data-testid="writeback-open"
              onClick={() => void run(() => store.open(issue.id))}
            >
              {t(`${WRITEBACK_I18N_PREFIX}.open`)}
            </ActionButton>
          )}
        </div>
      )}
      {dialogOpen && draft && effectId && (
        <WritebackDialog key={effectId} view={view} effectId={effectId} />
      )}
    </div>
  );
}
