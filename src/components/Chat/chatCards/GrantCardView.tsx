import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert, ShieldCheck, TimerOff } from "../../../shared/ui/icons";
import { logger } from "../../../platform/log";
import { useSecretCardLock } from "../../../features/mobile-companion/secretCardLock";
import { SecretCardPhoneNote } from "./SecretCardPhoneNote";
import {
  DecisionCard,
  useDeadlineChip,
  type DecisionStatus,
} from "../../../features/chat/decision-card";
import { SECRET_ENV_DECLINED } from "./AskSecretEnvCard";
import {
  markerAnswer,
  SECRET_ENV_GRANTED,
  storedStatus,
  type GrantCardProps,
} from "./grantCardShared";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 授权卡的文案 key（chat 命名空间）；卡头状态词统一读状态表，不在这里给。 */
export type GrantCardKeys = {
  title: string;
  risk: string;
  allow: string;
  deny: string;
  granted: string;
};

export type GrantCardViewProps = GrantCardProps & {
  testId: string;
  keys: GrantCardKeys;
  /** 允许所需的上下文齐备（如对话 id / SSH profile id）。 */
  canAllow: boolean;
  /** 用户点允许：经宿主命令记录授权；抛错则不回传确认标记。 */
  onAllow: () => Promise<void>;
  /** 变量名列表上方的额外信息（如目标主机）。 */
  detail?: ReactNode;
  /** 失败日志前缀（不含值）。 */
  logLabel: string;
};

/** 授权类卡片的共同外观与交互：允许 → 宿主命令 → 回确认标记；拒绝只回拒绝标记。 */
export function GrantCardView({
  questionId,
  spec,
  answer,
  answerExpired,
  timeoutSeconds,
  timeoutCategory,
  onSubmit,
  testId,
  keys,
  canAllow,
  onAllow,
  detail,
  logLabel,
}: GrantCardViewProps) {
  const { t } = useTranslation("chat");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useSecretCardLock(questionId);
  const answered = !!answer;
  const granted = storedStatus(answer) === SECRET_ENV_GRANTED;
  const locked = answered || !!answerExpired || busy || !canAllow;
  const status: DecisionStatus = answerExpired
    ? "expired"
    : answered
      ? granted
        ? "approved"
        : "rejected"
      : "waiting";
  const { chip } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: status === "waiting",
    fullTextKey: "question.timeoutRemaining",
  });

  const reply = (marker: string) => onSubmit(questionId, markerAnswer(spec.id, marker));

  // 允许 / 拒绝都先抢宿主锁：手机可能正在确认同一张卡（§6.22）。
  const allow = async () => {
    if (locked) return;
    await lock.run(async () => {
      setBusy(true);
      setError(null);
      try {
        await onAllow();
        reply(SECRET_ENV_GRANTED);
        return true;
      } catch (e) {
        logger.error(`${logLabel}: ${String(e)}`);
        setError(String(e));
        return false;
      } finally {
        setBusy(false);
      }
    });
  };

  return (
    <DecisionCard
      testId={testId}
      icon={
        answerExpired ? (
          <TimerOff size={CHAT_BLOCK_ICON_SIZE} />
        ) : (
          <ShieldAlert size={CHAT_BLOCK_ICON_SIZE} />
        )
      }
      title={answerExpired ? t("question.expired") : t(keys.title)}
      status={status}
      deadline={chip}
      timeoutCategory={timeoutCategory}
      timeoutExpired={!!answerExpired}
      footerHint={answerExpired ? t("question.expiredHint") : undefined}
      actions={
        status === "waiting" ? (
          <>
            <button
              type="button"
              onClick={() => void allow()}
              disabled={locked}
              className={CHAT_BUTTON_PRIMARY_CLASS}
            >
              <ShieldCheck size={CHAT_BUTTON_ICON_SIZE} />
              {t(keys.allow)}
            </button>
            <button
              type="button"
              onClick={() =>
                !answered && !busy && void lock.answer(() => reply(SECRET_ENV_DECLINED))
              }
              disabled={answered || busy || !!answerExpired}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t(keys.deny)}
            </button>
          </>
        ) : undefined
      }
    >
      <div className={`space-y-2 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <div className="text-body font-medium text-fg">{spec.question}</div>
        {detail}
        <ul className="space-y-0.5 font-mono text-body text-fg">
          {(spec.names ?? []).map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
        <p className="flex items-start gap-1.5 text-caption text-fg-muted">
          <ShieldCheck size={CHAT_BUTTON_ICON_SIZE} className="mt-0.5 shrink-0" />
          <span>{t(keys.risk)}</span>
        </p>
        {answered && (
          <div className="text-body text-fg-secondary">
            {t(granted ? keys.granted : "question.secretEnv.declined")}
          </div>
        )}
        <SecretCardPhoneNote answer={answer} phoneBusy={lock.phoneBusy} confirm />
        {error && <p className="text-caption text-danger">{error}</p>}
      </div>
    </DecisionCard>
  );
}
