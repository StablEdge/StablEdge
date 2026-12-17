import { X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import insufficientBalanceIcon from "../../assets/Insufficient_balance.svg";
import { ChatErrorNotice } from "../../components/Chat/ChatErrorNotice";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";
import { TEAM_MESSAGES } from "../../flavor/teamMessages";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { TEAM_QUOTA } from "../../flavor/teamQuota";
import type { ComposerBlockReason } from "./composerBlockReason";
import { PersonalAccountNotice, isPersonalNoticeReason } from "./PersonalAccountNotice";
import { useProjectInstructionNoticeStore } from "./projectInstructionNotice";
import { PasteNoticeAlerts } from "./composer/PasteNoticeAlerts";
import { NEW_THREAD_DRAFT_KEY } from "./draft/constants";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import { TEAM_SHARE_VIEWS } from "../../flavor/teamShareViews";
import { ColleagueStrip } from "./colleague-strip/ColleagueStrip";
import { useColleagueStripIntakeWatch } from "./colleague-strip/useColleagueStrip";
import { retryableTurnOf, retryFailedTurn } from "./errors/turnRetry";
import { DelistedThreadModelNotice } from "../model-delisting/DelistedThreadModelNotice";
import { MotionOffNotice } from "../motion-pref";

const EMPTY_SKIPS: never[] = [];
/** 额度用尽与公司余额不足两条提示共用的图标。 */
const BALANCE_ICON = <img src={insufficientBalanceIcon} alt="" className="size-[18px]" />;
const { BudgetExtensionEntry, QuotaRefreshButton } = TEAM_QUOTA;
const { ContentAuditComposerLine } = TEAM_MESSAGES;

/**
 * 输入框上方的提示条：额度用尽和个人账号发不了的原因（Q-305）优先，其次是本对话最近一次的错误
 * 与被跳过的工作区规则。
 */
export function ThreadComposerNotice({
  threadId,
  blockReason,
}: {
  threadId: string | null;
  blockReason: ComposerBlockReason;
}) {
  const { t } = useTranslation("chat");
  const errorNotice = useChatStore((s) => (threadId ? s.errorNoticeByThread[threadId] : undefined));
  const dismissErrorNotice = useChatStore((s) => s.dismissErrorNotice);
  const canRetryTurn = useChatStore((s) =>
    Boolean(threadId && errorNotice && retryableTurnOf(s, threadId, errorNotice)),
  );
  const loadModels = useModelStore((s) => s.loadModels);
  const instructionSkips = useProjectInstructionNoticeStore((s) =>
    threadId ? (s.byThread[threadId] ?? EMPTY_SKIPS) : EMPTY_SKIPS,
  );
  const dismissInstructionSkips = useProjectInstructionNoticeStore((s) => s.dismiss);
  const skippedSkills = TEAM_SKILLS.useSkippedSkills(threadId);
  const { SKIPPED_TEXT_KEY: SKILL_SKIPPED_TEXT_KEY, dismissSkippedSkills } = TEAM_SKILLS;
  const pasteKey = threadId ?? NEW_THREAD_DRAFT_KEY;
  // 同事提示条没显示时（空白新对话、额度用尽）也要记下待接受列表的基线。
  useColleagueStripIntakeWatch();
  const dismissButton = (onClick: () => void) => (
    <button
      type="button"
      className="shrink-0 rounded p-0.5 text-fg-muted hover:text-fg"
      aria-label={t("errors.actions.dismiss")}
      onClick={onClick}
    >
      <X size={16} aria-hidden />
    </button>
  );
  // 粘贴提示、「系统关了动画」的一次性提示、企业合规检测常驻行（Q-314）：新对话和已有对话都显示。
  const leadNotices = (
    <>
      <ContentAuditComposerLine />
      <PasteNoticeAlerts pasteKey={pasteKey} dismissButton={dismissButton} />
      <MotionOffNotice dismissButton={dismissButton} />
    </>
  );

  if (blockReason === "quota_exhausted") {
    return (
      <InlineAlert
        tone="danger"
        role="status"
        icon={BALANCE_ICON}
        className="w-full border-0 text-body"
        actions={
          <>
            <QuotaRefreshButton
              iconSize={16}
              className="rounded p-0.5 text-info transition-colors hover:opacity-80 disabled:opacity-50"
            />
            <BudgetExtensionEntry triggerClassName="text-body text-info hover:underline" />
          </>
        }
      >
        {t("input.quotaExhausted")}
      </InlineAlert>
    );
  }
  // P-037：公司钱包用完，只能找管理员充值，不给「申请额度」；刷新按钮用来在充值后重查权益。
  if (blockReason === "company_balance_insufficient") {
    return (
      <InlineAlert
        tone="danger"
        role="status"
        icon={BALANCE_ICON}
        className="w-full border-0 text-body"
        actions={
          <QuotaRefreshButton
            iconSize={16}
            className="rounded p-0.5 text-info transition-colors hover:opacity-80 disabled:opacity-50"
          />
        }
      >
        {t("errors.codes.companyBalanceInsufficient")}
      </InlineAlert>
    );
  }
  if (isPersonalNoticeReason(blockReason)) {
    return <PersonalAccountNotice reason={blockReason} />;
  }
  if (!threadId) {
    return (
      <>
        {leadNotices}
        <DelistedThreadModelNotice noticeKey={NEW_THREAD_DRAFT_KEY} dismissButton={dismissButton} />
      </>
    );
  }
  return (
    <>
      {leadNotices}
      {BUILD_CAPS.UB_SERVICES && <TEAM_SHARE_VIEWS.ColleagueShareThreadHost threadId={threadId} />}
      {/* 「待确认」不再单独一条：12-09 起是停靠条里的一个胶囊（ThreadComposerDock）。 */}
      <ColleagueStrip threadId={threadId} />
      <DelistedThreadModelNotice noticeKey={threadId} dismissButton={dismissButton} />
      {instructionSkips.length > 0 && (
        <InlineAlert
          tone="warning"
          role="status"
          data-testid="project-instructions-skipped"
          className="w-full text-body"
          actions={dismissButton(() => dismissInstructionSkips(threadId))}
        >
          {instructionSkips.map((skip) => (
            <div key={`${skip.reason}:${skip.detail}`} title={skip.detail || undefined}>
              {t(`projectInstructions.skipped.${skip.reason}`)}
            </div>
          ))}
        </InlineAlert>
      )}
      {skippedSkills.length > 0 && (
        <InlineAlert
          tone="warning"
          role="status"
          data-testid="enterprise-skill-skipped"
          className="w-full text-body"
          actions={dismissButton(() => dismissSkippedSkills(threadId))}
        >
          {skippedSkills.map((skill) =>
            skill.name ? (
              <div key={skill.skillUuid}>
                {t(SKILL_SKIPPED_TEXT_KEY.NAMED, { name: skill.name })}
              </div>
            ) : null,
          )}
          {skippedSkills.some((skill) => !skill.name) && (
            <div>{t(SKILL_SKIPPED_TEXT_KEY.GENERIC)}</div>
          )}
        </InlineAlert>
      )}
      {errorNotice && (
        <ChatErrorNotice
          notice={errorNotice}
          threadId={threadId}
          onDismiss={() => dismissErrorNotice(threadId)}
          onRefreshModels={() => void loadModels()}
          onRetry={canRetryTurn ? () => void retryFailedTurn(threadId) : undefined}
        />
      )}
    </>
  );
}
