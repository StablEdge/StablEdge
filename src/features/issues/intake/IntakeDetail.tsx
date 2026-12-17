import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem, IssueType, Tier } from "../../../generated/commands";
import { formatDateTime, getLocale } from "../../../i18n";
import { openExternal } from "../../../platform/shell";
import { FIELD_SELECT_CLASS, FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { PeerThreadLink } from "../../peer-inbox/PeerThreadLink";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { assigneeIncomplete, type AssigneeValue } from "../assigneeValue";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail } from "../issueLogic";
import { IssueTypeSelect } from "../IssueTypeSelect";
import { sourceI18nId } from "../platformSource";
import { SyncRouteField } from "../sync/SyncRouteField";
import { suggestedRoutes, type IssueSyncRoute } from "../sync/syncRouteLogic";
import { dispatchAfterAccept, intakeErrorKey } from "./acceptDispatch";
import { INTAKE_NOTE_KEY, REPLY_TONE, SUGGESTION_TONE } from "./constants";
import { isExternalActor } from "./actorTrust";
import { EXTERNAL_RISK_ACCEPT_KEY, EXTERNAL_RISK_ACCEPT_TEST_ID } from "./externalRiskConstants";
import { clampTier, handoffPicker, intakeTierCap, showsHandoffCap } from "./handoffLogic";
import { IntakeAssigneeField } from "./IntakeAssigneeField";
import { IntakeJudgeFailure } from "./IntakeJudgeFailure";
import { IntakeNotifyWatchButton } from "./IntakeNotifyWatchButton";
import { IntakeReceipts } from "./IntakeReceipts";
import {
  acceptPick,
  intakeActions,
  intakeHeadline,
  intakeNote,
  isWebLink,
  pickerFromSuggestion,
  tiersUpTo,
} from "./intakeLogic";
import { useIntakeStore } from "./intakeStore";
import { useIntakeActor } from "./useIntakeActor";

const SECTION_CLASS = "space-y-1";
const SECTION_TITLE_CLASS = "text-caption font-medium text-fg-secondary";
const BODY_TEXT_CLASS = "whitespace-pre-wrap break-words text-body text-fg";
const META_CLASS = "flex flex-wrap items-center gap-2 text-caption text-fg-secondary";
const ACTION_ROW_CLASS = "flex flex-wrap items-center gap-2";
const DANGER_BUTTON_CLASS = `${SETTINGS_INLINE_ACTION_BUTTON_CLASS} text-danger`;

export interface IntakeDetailProps {
  item: IntakeItem;
  /** 接入成功后跳到新建的任务。 */
  onAccepted: (issueId: string) => void;
}

/**
 * 一条待接入：发起人、来源、内容、系统建议与证据；本人接入（改标题与档位）或拒绝（回复来源）。
 * Agent 来源可跳回来源对话、改负责人与验收人（选同事时接受后补派出）；外部来源交给 Agent 见 `IntakeAssigneeField`。
 */
export function IntakeDetail({ item, onAccepted }: IntakeDetailProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const locale = getLocale();
  const actions = intakeActions(item);
  const agent = item.agent;
  const [picked, setPicked] = useState<AssigneeValue | null>(
    agent ? pickerFromSuggestion(agent) : item.handoffAllowed ? handoffPicker() : null,
  );
  const tiers = tiersUpTo(intakeTierCap(item, picked));
  const [title, setTitle] = useState(item.suggestedTitle ?? item.title);
  const [issueType, setIssueType] = useState<IssueType | null>(item.type ?? null);
  const [chosenTier, setTier] = useState<Tier>(tiers[tiers.length - 1] ?? item.capTier);
  const tier = clampTier(chosenTier, tiers);
  const [reason, setReason] = useState("");
  const note = intakeNote(item);
  const actor = useIntakeActor(item);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 本人没改过「同步到」时为 null，宿主按来源取默认。 */
  const [syncRoutes, setSyncRoutes] = useState<IssueSyncRoute[] | null>(null);
  /** Q315：外部来源交给 Agent 时是否放开执行封顶；默认不放开，只在交给 Agent 时发送。 */
  const [allowExec, setAllowExec] = useState(false);
  const handoffToAgent = showsHandoffCap(item, picked);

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
  const store = useIntakeStore.getState();
  const accept = () =>
    run(async () => {
      const next = await store.accept(item.id, {
        title: title.trim() || null,
        maxTier: tier,
        type: issueType,
        ...(picked ? acceptPick(picked) : {}),
        ...(syncRoutes ? { syncRoutes } : {}),
        ...(handoffToAgent && allowExec ? { allowExec: true } : {}),
      } as Parameters<typeof store.accept>[1]);
      await dispatchAfterAccept(next.issueId, picked, agent, onAccepted);
    });
  const reject = () => run(async () => void (await store.reject(item.id, reason)));
  const retry = (effectId: string) => run(() => store.retryReply(effectId));

  return (
    <div className="space-y-4 p-4" data-testid="intake-detail">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <ToneTag tone="info">{t(`issues.intake.source.${sourceI18nId(item.source)}`)}</ToneTag>
          {!agent && (
            <ToneTag tone={item.strength === "explicit" ? "success" : "neutral"}>
              {t(`issues.intake.strength.${item.strength}`)}
            </ToneTag>
          )}
          <h3 className="min-w-0 flex-1 break-words text-subtitle font-semibold text-fg">
            {intakeHeadline(item)}
          </h3>
        </div>
        <div className={META_CLASS}>
          {agent ? (
            <span className="flex min-w-0 items-center gap-1" data-testid="intake-origin">
              {t("issues.intake.originThread")}
              <PeerThreadLink threadId={agent.originThreadId} />
            </span>
          ) : (
            <span data-testid="intake-actor">
              {t("issues.intake.actor", { actor: actor.name })}
              {actor.org && <span className="text-fg-subtle"> · {actor.org}</span>}
            </span>
          )}
          {item.actorIsBot && <ToneTag tone="warning">{t("issues.intake.bot")}</ToneTag>}
          <IntakeNotifyWatchButton item={item} />
          <span className="tabular-nums text-fg-subtle">
            {formatDateTime(item.createdAt, locale)}
          </span>
          {agent ? null : isWebLink(item.link) ? (
            <button
              type="button"
              className="text-info hover:underline"
              onClick={() => void openExternal(item.link).catch(() => undefined)}
            >
              {t("issues.intake.openSource")}
            </button>
          ) : (
            <span className="break-all text-fg-subtle">{item.link}</span>
          )}
        </div>
      </header>

      {error !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(intakeErrorKey(error), { detail: issueErrorDetail(error) })}
        </InlineAlert>
      )}

      <section className={SECTION_CLASS}>
        <h4 className={SECTION_TITLE_CLASS}>{t("issues.intake.content")}</h4>
        <p className={BODY_TEXT_CLASS}>{agent ? agent.description || item.text : item.text}</p>
        {agent?.acceptance && (
          <p className="whitespace-pre-wrap break-words text-caption text-fg-secondary">
            {t("issues.field.acceptance")} · {agent.acceptance}
          </p>
        )}
      </section>

      {note && (
        <section className={SECTION_CLASS} data-testid="intake-note">
          <h4 className={SECTION_TITLE_CLASS}>{t(INTAKE_NOTE_KEY)}</h4>
          <p className={BODY_TEXT_CLASS}>{note}</p>
        </section>
      )}

      {!agent && (
        <section className={SECTION_CLASS} data-testid="intake-suggestion">
          <h4 className={SECTION_TITLE_CLASS}>{t("issues.intake.suggestionTitle")}</h4>
          <div className={META_CLASS}>
            <ToneTag tone={SUGGESTION_TONE[item.suggestion]}>
              {t(`issues.intake.suggestion.${item.suggestion}`)}
            </ToneTag>
            {item.judgeState !== "failed" && (
              <span className="text-fg-muted">{t(`issues.intake.judge.${item.judgeState}`)}</span>
            )}
            {item.wouldAccept && <ToneTag tone="info">{t("issues.intake.wouldAccept")}</ToneTag>}
          </div>
          <IntakeJudgeFailure item={item} />
          {item.suggestedScope && (
            <p className="text-caption text-fg-secondary">
              {t("issues.intake.scope", { scope: item.suggestedScope })}
            </p>
          )}
          {item.evidence.length > 0 && (
            <ul className="space-y-1 text-caption text-fg-secondary">
              {item.evidence.map((evidence) => (
                <li key={`${evidence.rule}:${evidence.quote}`} className="break-words">
                  <span className="font-medium">{evidence.rule}</span> · “{evidence.quote}”
                </li>
              ))}
            </ul>
          )}
          {item.rules.length > 0 && (
            <ul className="flex flex-wrap gap-1">
              {item.rules.map((rule) => (
                <li key={rule.rule}>
                  <ToneTag tone={rule.pass ? "success" : "warning"}>{rule.rule}</ToneTag>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {actions.decide ? (
        <section className="space-y-2">
          <div className="flex items-end gap-2" data-testid="intake-title-type">
            <label className="block min-w-0 flex-1 space-y-1">
              <span className={SECTION_TITLE_CLASS}>{t("issues.intake.acceptTitle")}</span>
              <input
                className={FIELD_TEXT_INPUT_CLASS}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <IssueTypeSelect value={issueType} onChange={setIssueType} />
          </div>
          {picked && (
            <IntakeAssigneeField
              picked={picked}
              onChange={setPicked}
              fromAgent={Boolean(agent)}
              handoffToAgent={handoffToAgent}
              allowExec={allowExec}
              onAllowExecChange={setAllowExec}
            />
          )}
          <SyncRouteField
            onChange={setSyncRoutes}
            initial={suggestedRoutes(agent)}
            showSummary
            testId="intake-sync-route"
          />
          {isExternalActor(item) && (
            <InlineAlert tone="warning" data-testid={EXTERNAL_RISK_ACCEPT_TEST_ID}>
              {t(EXTERNAL_RISK_ACCEPT_KEY)}
            </InlineAlert>
          )}
          <div className={ACTION_ROW_CLASS}>
            <select
              className={FIELD_SELECT_CLASS}
              value={tier}
              aria-label={t("issues.intake.tier")}
              onChange={(event) => setTier(event.target.value as Tier)}
            >
              {tiers.map((value) => (
                <option key={value} value={value}>
                  {t(`issues.tier.${value}`)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || (picked !== null && assigneeIncomplete(picked))}
              onClick={() => void accept()}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              {t("issues.intake.accept")}
            </button>
          </div>
          <textarea
            className={FIELD_TEXT_INPUT_CLASS}
            rows={2}
            value={reason}
            placeholder={t("issues.intake.reasonPlaceholder")}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void reject()}
            className={DANGER_BUTTON_CLASS}
          >
            {t("issues.intake.reject")}
          </button>
        </section>
      ) : (
        <section className={SECTION_CLASS} data-testid="intake-decision">
          <h4 className={SECTION_TITLE_CLASS}>{t(`issues.intake.state.${item.state}`)}</h4>
          <p className="text-caption text-fg-secondary">
            {t(`issues.intake.decidedBy.${item.decidedBy ?? "self"}`, {
              defaultValue: item.decidedBy ?? "",
            })}
            {item.decidedAt ? ` · ${formatDateTime(item.decidedAt, locale)}` : ""}
            {item.decisionReason ? ` · ${item.decisionReason}` : ""}
          </p>
          {item.replyState && (
            <div className={META_CLASS}>
              <StatusTag tone={REPLY_TONE[item.replyState]}>
                {t(`issues.intake.reply.${item.replyState}`, { count: item.replyAttempts })}
              </StatusTag>
              {actions.retryReply && item.replyEffectId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => item.replyEffectId && void retry(item.replyEffectId)}
                  className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
                >
                  {t("issues.intake.retryReply")}
                </button>
              )}
            </div>
          )}
          {actions.receipts && item.replyEffectId && (
            <IntakeReceipts effectId={item.replyEffectId} attempts={item.replyAttempts} />
          )}
        </section>
      )}
    </div>
  );
}
