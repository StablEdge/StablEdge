/** 对话流里的兜底模型切换提示条、断网轮询提示条（InlineAlert）与输出上限灰字提示（均持久化为 segment）。 */
import { useTranslation } from "react-i18next";
import { RotateCcw, Shuffle, Wifi, WifiOff } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { CHAT_BLOCK_ICON_SIZE } from "../surface/chatSurfaceStyles";
import type { NetworkWaitStatus, RenderTurn } from "../../../entities/chat/types";
import {
  isAuthorizedModelKey,
  resolveThreadModelKey,
  useModelStore,
} from "../../../stores/modelStore";
import { adoptFailoverModel } from "./adoptFailoverModel";
import {
  FAILOVER_ADOPT_BUTTON_CLASS,
  FAILOVER_NOTICE_I18N_KEY,
  FAILOVER_REASON,
  FAILOVER_REASON_FALLBACK_I18N_KEY,
  FAILOVER_REASON_I18N_KEY,
  NETWORK_WAIT_STATUS,
  OUTPUT_LIMIT_NOTICE_I18N_KEY,
} from "./constants";

export interface ModelFailoverNoticeProps {
  fromModel: string;
  toModel: string;
  reason: string;
  /** 所在对话；有它才显示「以后改用」按钮（按钮只改这条对话的模型）。 */
  threadId?: string | null;
  /** 切过去的 toModel 也没成功：只说明尝试过、没成功，不给「以后改用」。 */
  failed?: boolean;
}

export function ModelFailoverNotice({
  fromModel,
  toModel,
  reason,
  threadId,
  failed = false,
}: ModelFailoverNoticeProps) {
  const { t } = useTranslation("chat");
  const models = useModelStore((s) => s.models);
  const threadModel = useModelStore((s) => (threadId ? resolveThreadModelKey(s, threadId) : ""));
  const reasonText = t(FAILOVER_REASON_I18N_KEY[reason] ?? FAILOVER_REASON_FALLBACK_I18N_KEY);
  const labelOf = (key: string) =>
    models.find((m) => m.key === key)?.displayName || key || t("failover.unknownModel");
  const adopted = Boolean(threadId) && threadModel === toModel;
  const canAdopt =
    Boolean(threadId) && !failed && !adopted && isAuthorizedModelKey(models, toModel);
  const values = { from: labelOf(fromModel), to: labelOf(toModel), reason: reasonText };
  if (reason === FAILOVER_REASON.PRIMARY_RESTORED) {
    // 切回的是用户自己选的主模型：不是故障，也没有「以后改用」可选。
    return (
      <InlineAlert
        tone="info"
        role="status"
        data-testid="model-failover-restored-notice"
        icon={<RotateCcw size={CHAT_BLOCK_ICON_SIZE} />}
      >
        {t(FAILOVER_NOTICE_I18N_KEY.RESTORED, values)}
      </InlineAlert>
    );
  }
  const handledKey = adopted
    ? FAILOVER_NOTICE_I18N_KEY.ADOPTED
    : threadId && threadModel === fromModel
      ? FAILOVER_NOTICE_I18N_KEY.NEXT_USES_FROM
      : FAILOVER_NOTICE_I18N_KEY.TURN_ONLY;
  const textKey = failed ? FAILOVER_NOTICE_I18N_KEY.FAILED : handledKey;
  return (
    <InlineAlert
      tone="info"
      role="status"
      data-testid="model-failover-notice"
      icon={<Shuffle size={CHAT_BLOCK_ICON_SIZE} />}
      actions={
        canAdopt && threadId ? (
          <button
            type="button"
            data-testid="model-failover-adopt"
            className={FAILOVER_ADOPT_BUTTON_CLASS}
            onClick={() => adoptFailoverModel(threadId, toModel)}
          >
            {t("failover.adoptAction", { to: values.to })}
          </button>
        ) : null
      }
    >
      {t(textKey, values)}
    </InlineAlert>
  );
}

export interface NetworkWaitNoticeProps {
  status: NetworkWaitStatus;
  waitedSeconds: number;
}

export function NetworkWaitNotice({ status, waitedSeconds }: NetworkWaitNoticeProps) {
  const { t } = useTranslation("chat");
  const restored = status === NETWORK_WAIT_STATUS.RESTORED;
  return (
    <InlineAlert
      tone={restored ? "success" : "warning"}
      role="status"
      data-testid="network-wait-notice"
      icon={
        restored ? <Wifi size={CHAT_BLOCK_ICON_SIZE} /> : <WifiOff size={CHAT_BLOCK_ICON_SIZE} />
      }
    >
      {restored
        ? t("failover.networkRestored", { seconds: Math.round(waitedSeconds) })
        : t("failover.networkWaiting")}
    </InlineAlert>
  );
}

/** failoverNoticePart 产出的三类提示 part。 */
export type NoticePart = Extract<
  RenderTurn["parts"][number],
  { type: "model_failover" | "network_wait" | "output_limit" }
>;

/** 对话流里一条提示 part 的渲染入口（assistantPartNodes 已到行数上限，分支收在这里）。 */
export function NoticePartNode({ part, threadId }: { part: NoticePart; threadId?: string | null }) {
  if (part.type === "model_failover") return <ModelFailoverNotice {...part} threadId={threadId} />;
  if (part.type === "network_wait") {
    return <NetworkWaitNotice status={part.status} waitedSeconds={part.waitedSeconds} />;
  }
  return <OutputLimitNotice />;
}

/** 自动续写用满仍没写完：回答末尾一行灰字，不是错误。 */
export function OutputLimitNotice() {
  const { t } = useTranslation("chat");
  return (
    <p role="status" data-testid="output-limit-notice" className="text-caption text-fg-muted">
      {t(OUTPUT_LIMIT_NOTICE_I18N_KEY)}
    </p>
  );
}
