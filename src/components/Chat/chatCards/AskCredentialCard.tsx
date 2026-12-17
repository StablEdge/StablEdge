import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, ShieldCheck, TimerOff } from "../../../shared/ui/icons";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { useSecretCardLock } from "../../../features/mobile-companion/secretCardLock";
import { SecretCardPhoneNote } from "./SecretCardPhoneNote";
import {
  DecisionCard,
  useDeadlineChip,
  type DecisionStatus,
} from "../../../features/chat/decision-card";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_FIELD_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 与 sidecar `ask_user_tool.CREDENTIAL_SAVED / CREDENTIAL_DECLINED` 对齐的确认标记。 */
export const CREDENTIAL_SAVED = "credential_saved";
export const CREDENTIAL_DECLINED = "credential_declined";

function parseStoredAck(answer: string | undefined): { status: string; username: string } | null {
  if (!answer) return null;
  try {
    const payload = JSON.parse(answer) as {
      answers?: Array<{ selected?: string[]; free_text?: string }>;
    };
    const first = payload.answers?.[0];
    if (!first) return null;
    return {
      status: first.selected?.[0] ?? "",
      username: String(first.free_text ?? ""),
    };
  } catch {
    return null;
  }
}

/**
 * `ask_user(input_kind="credential")` 的专用卡片：账号密码由用户在这里输入，前端直接
 * 调 `browser_credential_upsert(owner="agent")` 写入本机保管箱；回传 sidecar 的只有
 * `credential_saved` / `credential_declined` 与用户名，**密码不进聊天流、不进模型**。
 */
export function AskCredentialCard({
  questionId,
  spec,
  answer,
  answerExpired,
  timeoutSeconds,
  timeoutCategory,
  onSubmit,
}: {
  questionId: string;
  spec: UserQuestionSpec;
  answer?: string;
  answerExpired?: boolean;
  /** sidecar 给的等待时长；0 / 缺省为不限时。 */
  timeoutSeconds?: number;
  timeoutCategory?: string;
  onSubmit: (questionId: string, answer: string) => void;
}) {
  const { t } = useTranslation("chat");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useSecretCardLock(questionId);
  const answered = !!answer;
  const stored = parseStoredAck(answer);
  const domain = spec.domain ?? "";
  const locked = answered || !!answerExpired || saving;
  const canSave = !locked && username.trim().length > 0 && password.length > 0;

  const reply = (status: string, name: string) =>
    onSubmit(
      questionId,
      JSON.stringify({
        answers: [{ question_id: spec.id, selected: [status], free_text: name }],
      }),
    );

  // 保存 / 拒绝都先抢宿主锁：手机可能正在填同一张卡（§6.22）。
  const handleSave = async () => {
    if (!canSave) return;
    await lock.run(async () => {
      setSaving(true);
      setError(null);
      try {
        await invokeCmd(CMD.BROWSER_CREDENTIAL_UPSERT, {
          id: null,
          domain,
          username: username.trim(),
          password,
          owner: "agent",
          scopeToken: requireAccountScopeToken(),
        });
        setPassword("");
        reply(CREDENTIAL_SAVED, username.trim());
        return true;
      } catch (e) {
        logger.error(`保存 agent 账号失败: ${String(e)}`);
        setError(String(e));
        return false;
      } finally {
        setSaving(false);
      }
    });
  };

  const handleDecline = () => {
    if (locked) return;
    void lock.answer(() => reply(CREDENTIAL_DECLINED, ""));
  };

  const savedAck = stored?.status === CREDENTIAL_SAVED;
  const HeaderIcon = answerExpired ? TimerOff : KeyRound;
  const status: DecisionStatus = answerExpired
    ? "expired"
    : answered
      ? savedAck
        ? "saved"
        : "rejected"
      : "waiting";
  const { chip } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: status === "waiting",
    fullTextKey: "question.timeoutRemaining",
  });

  return (
    <DecisionCard
      testId="ask-credential-card"
      icon={<HeaderIcon size={CHAT_BLOCK_ICON_SIZE} />}
      title={answerExpired ? t("question.expired") : t("question.credential.title")}
      summary={domain || undefined}
      summaryClassName="font-mono"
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
              onClick={() => void handleSave()}
              disabled={!canSave}
              className={CHAT_BUTTON_PRIMARY_CLASS}
            >
              <KeyRound size={CHAT_BUTTON_ICON_SIZE} />
              {saving ? t("question.credential.saving") : t("question.credential.save")}
            </button>
            <button
              type="button"
              onClick={handleDecline}
              disabled={locked}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t("question.credential.decline")}
            </button>
          </>
        ) : undefined
      }
    >
      <div className={`space-y-2 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <div className="text-body font-medium text-fg">{spec.question}</div>
        <p className="flex items-start gap-1.5 text-caption text-fg-muted">
          <ShieldCheck size={CHAT_BUTTON_ICON_SIZE} className="mt-0.5 shrink-0" />
          <span>{t("question.credential.privacy")}</span>
        </p>
        {answered ? (
          <div className="text-body text-fg-secondary">
            {savedAck
              ? t("question.credential.saved", { username: stored?.username ?? "" })
              : t("question.credential.declined")}
          </div>
        ) : (
          <div className="space-y-1.5">
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={locked}
              aria-label={t("question.credential.username")}
              placeholder={t("question.credential.username")}
              className={CHAT_FIELD_CLASS}
            />
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSave();
              }}
              disabled={locked}
              aria-label={t("question.credential.password")}
              placeholder={t("question.credential.password")}
              className={CHAT_FIELD_CLASS}
            />
            {error && <p className="text-caption text-danger">{error}</p>}
          </div>
        )}
        <SecretCardPhoneNote answer={answer} phoneBusy={lock.phoneBusy} />
      </div>
    </DecisionCard>
  );
}
