/**
 * 上下文压缩任务条目（问题 2 可观测化）。
 *
 * 压缩是对话流里与思考/工具同级的任务条目，三态：
 * - running：与「正在编辑 xxx」同款的单行状态，动词流光，后面是
 *   「N 条消息 · 上下文 X 词元 → …」，压缩结果未出前箭头后是转圈；
 * - done：流光结束即冻结成同一行，动词不再流光，前面说清哪些消息被摘要、哪些原样保留，
 *   箭头前后是压缩前后整段上下文（含系统提示与工具定义）的词元数；
 *   模型内部 handoff 摘要不进入用户可见 UI；
 * - failed：同样是一行，动词转危险色，后面是失败原因（过长截断，悬停看全文）。
 *   流被停止 / 断开 / 界面重载导致压缩没跑完（`interrupted`，或所在轮已结束却仍是 running）
 *   不是错误：中性色定格成「已中断」，不转圈。
 * 三态都不套工具框。
 */
import { Archive, RotateCcw } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CompactRunStatus } from "../../../entities/chat/types";
import { formatNumber, getLocale } from "../../../i18n";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { DecisionCard } from "../../../features/chat/decision-card";
import {
  CHAT_BLOCK_BODY_PAD_CLASS,
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_ICON_SIZE,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";
import { ShimmerStatusLine } from "./ShimmerStatusLine";

const COMPACT_SPINNER_SIZE = 12;

/** 「消息说明 · 上下文 X 词元 → Y 词元」；`tokensAfter` 为 null 时箭头后转圈。 */
function CompactStats({
  messagesText,
  tokensBefore,
  tokensAfter,
}: {
  messagesText: string;
  tokensBefore: number;
  tokensAfter: number | null;
}) {
  const { t } = useTranslation("chat");
  const locale = getLocale();
  const tokensLabel = t("usage.tokens");
  const before = t("compact.lineTokens", {
    tokens: formatNumber(tokensBefore, locale),
    tokensLabel,
  });
  return (
    <span className="inline-flex items-center gap-1.5 tabular-nums">
      {messagesText && <span>{messagesText}</span>}
      {messagesText && <span aria-hidden="true">·</span>}
      <span>{t("compact.contextLabel")}</span>
      <span>{before}</span>
      <span aria-hidden="true">→</span>
      {tokensAfter === null ? (
        <RingSpinner
          size={COMPACT_SPINNER_SIZE}
          label={t("compact.running")}
          className="text-fg-muted"
        />
      ) : (
        <span>
          {t("compact.lineTokens", { tokens: formatNumber(tokensAfter, locale), tokensLabel })}
        </span>
      )}
    </span>
  );
}

export function CompactStatusCard({
  status,
  tokensBefore,
  messagesBefore,
  reason,
  interrupted = false,
  turnEnded = false,
}: {
  status: CompactRunStatus;
  tokensBefore: number;
  messagesBefore: number;
  reason?: string;
  /** 流中断收尾时写入的标记。 */
  interrupted?: boolean;
  /** 所在轮已确定结束：仍是 running 说明压缩再也不会回来（旧记录、没收到终止帧）。 */
  turnEnded?: boolean;
}) {
  const { t } = useTranslation("chat");
  const messagesText =
    messagesBefore > 0 ? t("compact.lineMessages", { count: messagesBefore }) : "";
  if (interrupted || (turnEnded && status === "running")) {
    return <ShimmerStatusLine variant="settled" verb={t("compact.interrupted")} />;
  }
  if (status === "failed") {
    return (
      <ShimmerStatusLine
        variant="danger"
        verb={t("compact.failed")}
        name={reason ? <span title={reason}>{reason}</span> : undefined}
      />
    );
  }
  return (
    <ShimmerStatusLine
      verb={t("compact.runningVerb")}
      name={
        <CompactStats messagesText={messagesText} tokensBefore={tokensBefore} tokensAfter={null} />
      }
    />
  );
}

export function CompactDoneCard({
  tokensBefore,
  tokensAfter,
  messagesCompacted,
  messagesBefore,
  background = false,
  messagesRetained = 0,
}: {
  tokensBefore: number;
  tokensAfter: number;
  messagesCompacted: number;
  messagesBefore: number;
  /** 后台整理换入的摘要：只摘要较早的消息，最近的原样保留。 */
  background?: boolean;
  /** 后台换入时原样保留的尾部消息条数；轮后送达与旧记录为 0，退回「最近几轮」。 */
  messagesRetained?: number;
}) {
  const { t } = useTranslation("chat");
  // 后台整理只摘要切点之前的消息；同步压缩摘要整段历史，旧记录没有压缩前条数时退回被压掉的条数。
  const summarized = background ? messagesCompacted : messagesBefore || messagesCompacted;
  let messagesText = "";
  if (summarized > 0 && !background) {
    messagesText = t("compact.statsSummarized", { count: summarized });
  } else if (summarized > 0 && messagesRetained > 0) {
    messagesText = t("compact.statsSplitRetained", {
      summarized,
      retained: messagesRetained,
    });
  } else if (summarized > 0) {
    messagesText = t("compact.statsSplit", { count: summarized });
  }
  return (
    <ShimmerStatusLine
      variant="settled"
      verb={background ? t("compact.backgroundDoneVerb") : t("compact.doneVerb")}
      name={
        <CompactStats
          messagesText={messagesText}
          tokensBefore={tokensBefore}
          tokensAfter={tokensAfter}
        />
      }
    />
  );
}

export function RecoverableModelFailureCard({
  modelKey,
  safeMessage,
  selectedModelKey,
  onResume,
}: {
  modelKey: string;
  safeMessage: string;
  selectedModelKey: string;
  onResume?: (modelKey: string) => void;
}) {
  const { t } = useTranslation("chat");
  const canRetryOriginal = Boolean(onResume && modelKey && modelKey !== "auto");
  const canContinueSelected = Boolean(onResume && selectedModelKey && selectedModelKey !== "auto");
  return (
    <DecisionCard
      testId="recoverable-model-failure-card"
      icon={<Archive size={CHAT_BLOCK_ICON_SIZE} />}
      title={t("compact.recoverableTitle")}
      status="failed"
      actions={
        canRetryOriginal || canContinueSelected ? (
          // 外壳里主按钮一律排第一（与中断卡、密钥卡一致）。
          <>
            {canContinueSelected ? (
              <button
                type="button"
                onClick={() => onResume?.(selectedModelKey)}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                {t("compact.continueSelected")}
              </button>
            ) : null}
            {canRetryOriginal ? (
              <button
                type="button"
                onClick={() => onResume?.(modelKey)}
                className={CHAT_BUTTON_SOFT_CLASS}
              >
                <RotateCcw size={CHAT_BUTTON_ICON_SIZE} />
                {t("compact.retryOriginal")}
              </button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <div className={`${CHAT_BLOCK_BODY_PAD_CLASS} text-caption text-fg-muted`}>
        <p>{t("compact.recoverableDescription", { message: safeMessage })}</p>
        <p className="mt-1">
          {t("compact.failedModel", {
            model: modelKey && modelKey !== "auto" ? modelKey : t("compact.unknownModel"),
          })}
        </p>
      </div>
    </DecisionCard>
  );
}
