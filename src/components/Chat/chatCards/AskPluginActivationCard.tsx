import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Puzzle, ShieldCheck, TimerOff } from "../../../shared/ui/icons";
import type { UserQuestionSpec } from "../../../entities/chat/types";
import { logger } from "../../../platform/log";
import { BUILD_CAPS } from "../../../platform/buildFlavor";
import { activatePluginForThread } from "../../../platform/pluginWorkers";
import { grantLocalAccessForPlugin } from "../../../features/knowledge-plugins/grantLocalAccess";
import { requestAbilityFocus } from "../../../stores/abilityFocusRequestStore";
import {
  activationThreadKey,
  usePluginActivationStore,
} from "../../../features/plugin-workspace/pluginActivationStore";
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
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 与 sidecar `plugin_worker_constants` 对齐的确认标记；接入动作只经宿主命令，卡片不伪造。 */
export const PLUGIN_ACTIVATED = "plugin_activated";
export const PLUGIN_DECLINED = "plugin_declined";
export const PLUGIN_GRANT_OPENED = "plugin_grant_opened";

function parseStoredAck(answer: string | undefined): string {
  if (!answer) return "";
  try {
    const payload = JSON.parse(answer) as { answers?: Array<{ selected?: string[] }> };
    return payload.answers?.[0]?.selected?.[0] ?? "";
  } catch {
    return "";
  }
}

/**
 * Q314「接入本对话」卡片（B 方案）：点「接入」先经宿主命令 `plugin_thread_activate`
 * 重复校验（可否接入 / 本电脑授权 / 手机放宽档），通过后写入 `activatedByThread`，
 * **从下一条消息开始生效**，本轮不重试调用。`grantRequired` 时主按钮是「去设置授权」，
 * 只回 `plugin_grant_opened`，不接入；能力位 PLUGIN_INLINE_GRANT（Me）时改成「允许并接入」：先授予本电脑模式再接入。
 */
export function AskPluginActivationCard({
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answered = !!answer;
  const ack = parseStoredAck(answer);
  const pluginId = spec.pluginId ?? "";
  const name = spec.pluginName || pluginId;
  const grantRequired = !!spec.grantRequired;
  const inlineGrant = grantRequired && BUILD_CAPS.PLUGIN_INLINE_GRANT;
  const locked = answered || !!answerExpired || busy;

  const reply = (marker: string) =>
    onSubmit(
      questionId,
      JSON.stringify({
        answers: [{ question_id: spec.id, selected: [marker], free_text: "" }],
      }),
    );

  const handleConnect = async () => {
    const threadId = spec.threadId ?? "";
    if (locked || !pluginId || !threadId) return;
    setBusy(true);
    setError(null);
    try {
      if (inlineGrant) await grantLocalAccessForPlugin(pluginId);
      await activatePluginForThread(threadId, pluginId);
      // 不经 activateForThread：它只收 catalog 里的插件，catalog 未加载时会丢登记，
      // 随后 pluginRegistrySync 整组覆盖会把宿主刚写入的那条抹掉。这里只在未接入时点亮。
      const store = usePluginActivationStore.getState();
      const threadKey = activationThreadKey(threadId);
      if (!(store.activatedByThread[threadKey] ?? []).includes(pluginId)) {
        store.toggleForThread(threadKey, pluginId);
      }
      reply(PLUGIN_ACTIVATED);
    } catch (e) {
      logger.error(`接入插件失败: ${String(e)}`);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenSettings = () => {
    if (locked || !pluginId) return;
    // 落到「能力 › 已装载 › 插件」并高亮该插件，本电脑模式在插件详情里授予。
    requestAbilityFocus("plugin", pluginId);
    reply(PLUGIN_GRANT_OPENED);
  };

  const handleDecline = () => {
    if (locked) return;
    reply(PLUGIN_DECLINED);
  };

  const HeaderIcon = answerExpired ? TimerOff : Puzzle;
  // 接入 = 已允许；去设置授权只是用户做了选择，不算拒绝，记作已回答。
  const status: DecisionStatus = answerExpired
    ? "expired"
    : !answered
      ? "waiting"
      : ack === PLUGIN_ACTIVATED
        ? "approved"
        : ack === PLUGIN_GRANT_OPENED
          ? "answered"
          : "rejected";
  const { chip } = useDeadlineChip({
    seconds: timeoutSeconds,
    category: timeoutCategory,
    active: status === "waiting",
    fullTextKey: "question.timeoutRemaining",
  });

  return (
    <DecisionCard
      testId="ask-plugin-activation-card"
      icon={<HeaderIcon size={CHAT_BLOCK_ICON_SIZE} />}
      title={answerExpired ? t("question.expired") : t("question.pluginActivation.title")}
      summary={name || undefined}
      status={status}
      deadline={chip}
      timeoutCategory={timeoutCategory}
      timeoutExpired={!!answerExpired}
      footerHint={answerExpired ? t("question.expiredHint") : undefined}
      actions={
        status === "waiting" ? (
          <>
            {grantRequired && !inlineGrant ? (
              <button
                type="button"
                onClick={handleOpenSettings}
                disabled={locked}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                <Puzzle size={CHAT_BUTTON_ICON_SIZE} />
                {t("question.pluginActivation.goSettings")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleConnect()}
                disabled={locked || !pluginId || !spec.threadId}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                <Puzzle size={CHAT_BUTTON_ICON_SIZE} />
                {busy
                  ? t("question.pluginActivation.connecting")
                  : t(
                      inlineGrant
                        ? "question.pluginActivation.allow"
                        : "question.pluginActivation.connect",
                    )}
              </button>
            )}
            <button
              type="button"
              onClick={handleDecline}
              disabled={locked}
              className={CHAT_BUTTON_GHOST_CLASS}
            >
              {t("question.pluginActivation.decline")}
            </button>
          </>
        ) : undefined
      }
    >
      <div className={`space-y-2 ${CHAT_BLOCK_BODY_PAD_CLASS}`}>
        <div className="text-body font-medium text-fg">
          {t(
            grantRequired
              ? "question.pluginActivation.grantPrompt"
              : "question.pluginActivation.prompt",
            {
              name,
            },
          )}
        </div>
        <p className="flex items-start gap-1.5 text-caption text-fg-muted">
          <ShieldCheck size={CHAT_BUTTON_ICON_SIZE} className="mt-0.5 shrink-0" />
          <span>
            {t(
              inlineGrant
                ? "question.pluginActivation.allowNext"
                : grantRequired
                  ? "question.pluginActivation.grantNext"
                  : "question.pluginActivation.nextTurn",
            )}
          </span>
        </p>
        {answered && (
          <div className="text-body text-fg-secondary">
            {ack === PLUGIN_ACTIVATED
              ? t("question.pluginActivation.connected", { name })
              : ack === PLUGIN_GRANT_OPENED
                ? t("question.pluginActivation.grantOpened", { name })
                : t("question.pluginActivation.declined", { name })}
          </div>
        )}
        {error && <p className="text-caption text-danger">{error}</p>}
      </div>
    </DecisionCard>
  );
}
