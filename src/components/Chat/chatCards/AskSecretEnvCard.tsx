import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, ShieldCheck, TimerOff, Trash2 } from "../../../shared/ui/icons";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import type { SecretEnvEntry } from "../../../generated/commands";
import {
  SECRET_ENV_GROUP_MAX,
  SECRET_ENV_GROUP_NAME_MAX_CHARS,
} from "../../../generated/secretEnvProtocol";
import { defaultGroupName, groupWouldOverflow } from "../../../entities/secretEnv/groups";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { logger } from "../../../platform/log";
import { useSecretCardLock } from "../../../features/mobile-companion/secretCardLock";
import { storedStatus } from "./grantCardShared";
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
  CHAT_HINT_TAG_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 与 sidecar `ask_user_tool.SECRET_ENV_*` 对齐的确认标记。 */
export const SECRET_ENV_SAVED = "secret_env_saved";
export const SECRET_ENV_DELETED = "secret_env_deleted";
export const SECRET_ENV_DECLINED = "secret_env_declined";

const INPUT_CLASS = `${CHAT_FIELD_CLASS} font-mono`;
/**
 * 密码框列表：一次最多 SECRET_ENV_GROUP_MAX（6）个变量，多个时两列排，6 个框三行放得下；
 * 变量名换行等意外变高时列表内部滚动，底部按钮始终贴在卡片底部。
 */
const FIELD_LIST_CLASS = "grid max-h-72 gap-x-3 gap-y-1.5 overflow-y-auto overscroll-contain";

/** 已作答后的结局：保存 / 删除是完成，其余（含拒绝、认不出的标记）按已拒绝。 */
const SETTLED_STATUS: Record<string, DecisionStatus> = {
  [SECRET_ENV_SAVED]: "saved",
  [SECRET_ENV_DELETED]: "deleted",
  [SECRET_ENV_DECLINED]: "rejected",
};

/**
 * `secret_env(action="request" | "delete")` 的确认卡：录入时每个变量一个密码框，前端直接
 * 调 `secret_env_set` 写本机钥匙串；删除时用户确认后调 `secret_env_delete`。回传 sidecar 的
 * 只有确认标记，**值不进聊天流、不进模型**。
 */
export function AskSecretEnvCard({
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
  const isDelete = spec.inputKind === "secret_env_delete";
  const names = spec.names ?? [];
  const existing = new Set(spec.existing ?? []);
  const [values, setValues] = useState<Record<string, string>>({});
  const [group, setGroup] = useState(() => defaultGroupName(names, spec.group));
  const [listed, setListed] = useState<SecretEnvEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useSecretCardLock(questionId);
  const answered = !!answer;
  const status = storedStatus(answer);
  const locked = answered || !!answerExpired || busy;
  // 组名非空时取一次列表做容量预检（Q-84）；放不下就禁用保存，宿主另有 SECRET_ENV_GROUP_FULL 兜底。
  const wantsGroup = !isDelete && !answered && !answerExpired && group.trim() !== "";
  const full = !!listed && groupWouldOverflow(listed, group, names);
  const canSave = !locked && !full && names.length > 0 && names.every((name) => !!values[name]);

  useEffect(() => {
    if (!wantsGroup || listed) return;
    let live = true;
    invokeCmd(CMD.SECRET_ENV_LIST, {})
      .then((entries) => live && setListed(entries))
      .catch((e) => logger.warn(`密钥组容量预检取列表失败: ${String(e)}`));
    return () => {
      live = false;
    };
  }, [wantsGroup, listed]);

  const reply = (marker: string) =>
    onSubmit(
      questionId,
      JSON.stringify({ answers: [{ question_id: spec.id, selected: [marker], free_text: "" }] }),
    );

  // 保存 / 删除 / 拒绝都先抢宿主锁：手机可能正在填同一张卡（§6.22）。
  const run = (action: () => Promise<unknown>, marker: string) =>
    lock.run(async () => {
      setBusy(true);
      setError(null);
      try {
        await action();
        setValues({});
        reply(marker);
        return true;
      } catch (e) {
        logger.error(`密钥环境变量操作失败: ${String(e)}`);
        setError(String(e));
        return false;
      } finally {
        setBusy(false);
      }
    });

  const save = () =>
    canSave &&
    run(
      () =>
        invokeCmd(CMD.SECRET_ENV_SET, {
          items: names.map((name) => ({ name, value: values[name] ?? "" })),
          description: spec.description ?? "",
          group: group.trim() || null,
          threadId: spec.threadId ?? null,
          scopeToken: requireAccountScopeToken(),
        }),
      SECRET_ENV_SAVED,
    );
  const remove = () =>
    !locked &&
    run(
      () =>
        invokeCmd(CMD.SECRET_ENV_DELETE, {
          names,
          threadId: spec.threadId ?? null,
          scopeToken: requireAccountScopeToken(),
        }),
      SECRET_ENV_DELETED,
    );

  const title = answerExpired
    ? t("question.expired")
    : t(isDelete ? "question.secretEnv.deleteTitle" : "question.secretEnv.title");
  const cardStatus: DecisionStatus = answerExpired
    ? "expired"
    : answered
      ? (SETTLED_STATUS[status] ?? "rejected")
      : "waiting";
  const { chip } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: cardStatus === "waiting",
    fullTextKey: "question.timeoutRemaining",
  });
  const HeaderIcon = answerExpired ? TimerOff : isDelete ? Trash2 : KeyRound;
  const doneText =
    status === SECRET_ENV_SAVED
      ? t("question.secretEnv.saved")
      : status === SECRET_ENV_DELETED
        ? t("question.secretEnv.deleted")
        : t("question.secretEnv.declined");

  return (
    <DecisionCard
      testId="ask-secret-env-card"
      icon={<HeaderIcon size={CHAT_BLOCK_ICON_SIZE} />}
      title={title}
      status={cardStatus}
      deadline={chip}
      timeoutCategory={timeoutCategory}
      timeoutExpired={!!answerExpired}
      footerHint={answerExpired ? t("question.expiredHint") : undefined}
      actions={
        cardStatus === "waiting" ? (
          <>
            {isDelete ? (
              <button
                type="button"
                onClick={() => void remove()}
                disabled={locked}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                <Trash2 size={CHAT_BUTTON_ICON_SIZE} />
                {t("question.secretEnv.confirmDelete")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void save()}
                disabled={!canSave}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                <KeyRound size={CHAT_BUTTON_ICON_SIZE} />
                {busy ? t("question.secretEnv.saving") : t("question.secretEnv.save")}
              </button>
            )}
            <button
              type="button"
              onClick={() => !locked && void lock.answer(() => reply(SECRET_ENV_DECLINED))}
              disabled={locked}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t(isDelete ? "question.secretEnv.keep" : "question.secretEnv.decline")}
            </button>
          </>
        ) : undefined
      }
    >
      <div className={`space-y-2 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <div className="text-body font-medium text-fg">{spec.question}</div>
        {!isDelete && (
          <p className="flex items-start gap-1.5 text-caption text-fg-muted">
            <ShieldCheck size={CHAT_BUTTON_ICON_SIZE} className="mt-0.5 shrink-0" />
            <span>{t("question.secretEnv.privacy")}</span>
          </p>
        )}
        {answered ? (
          <div className="text-body text-fg-secondary">{doneText}</div>
        ) : isDelete ? (
          <ul className="space-y-0.5 font-mono text-body text-fg">
            {names.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        ) : (
          <div
            className={`${FIELD_LIST_CLASS} ${names.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}
            data-testid="secret-env-fields"
          >
            {names.map((name) => (
              <label key={name} className="block space-y-0.5">
                <span className="flex items-center gap-2 break-all font-mono text-caption text-fg-secondary">
                  {name}
                  {existing.has(name) && (
                    <span className={CHAT_HINT_TAG_CLASS}>
                      {t("question.secretEnv.willOverwrite")}
                    </span>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="off"
                  value={values[name] ?? ""}
                  onChange={(e) => setValues((prev) => ({ ...prev, [name]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void save();
                  }}
                  disabled={locked}
                  aria-label={name}
                  placeholder={t("question.secretEnv.valuePlaceholder")}
                  className={INPUT_CLASS}
                />
              </label>
            ))}
          </div>
        )}
        {!answered && !isDelete && (
          <label className="flex items-center gap-2 text-caption text-fg-secondary">
            <span className="shrink-0">{t("question.secretEnv.groupLabel")}</span>
            <input
              value={group}
              maxLength={SECRET_ENV_GROUP_NAME_MAX_CHARS}
              onChange={(e) => setGroup(e.target.value)}
              disabled={locked}
              aria-label={t("question.secretEnv.groupLabel")}
              placeholder={t("question.secretEnv.groupPlaceholder")}
              className={CHAT_FIELD_CLASS}
            />
          </label>
        )}
        {full && (
          <p className="text-caption text-warning" data-testid="secret-env-group-full">
            {t("question.secretEnv.groupFull", { max: SECRET_ENV_GROUP_MAX })}
          </p>
        )}
        <SecretCardPhoneNote answer={answer} phoneBusy={lock.phoneBusy} confirm={isDelete} />
        {error && <p className="text-caption text-danger">{error}</p>}
      </div>
    </DecisionCard>
  );
}
