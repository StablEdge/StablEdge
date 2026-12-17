import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, MessageCircle } from "../../shared/ui/icons";
import type { ChannelConfig, ConnectorAccountConfig, PendingPeer } from "../../generated/commands";
import { approvePeer, getPendingPeers } from "../../api/channel";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import type { ChannelEntry } from "./channelCatalog";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { channelKindFromThreadId } from "./channelThreadId";
import { CHAT_BUTTON_PRIMARY_CLASS, RC_BRAND_CLASS, RC_ROW_CLASS } from "./remoteControlStyles";

export const FIRST_MESSAGE_POLL_MS = 2_000;
const TICK_MS = 1_000;

/** 第一条消息到了没有：先问我的账号看待放行列表，自动放行的看宿主写渠道对话的事件。 */
export type FirstMessage =
  | { kind: "waiting" }
  | { kind: "pending"; peer: PendingPeer }
  | { kind: "arrived"; approved: boolean };

/**
 * 向导第 3 步「第一条消息」：实时等对方发来第一条，收到后就地显示；「先问我」的账号（QQ）直接
 * 在这里放行。Webhook 只发不收，这一步只说明已保存。
 *
 * 宿主的待放行记录只有路由标识、没有消息正文（`PendingPeer`），所以这里显示的是会话 ID，不是
 * 「张三：在吗」这样的预览——要预览得宿主补字段。
 */
export function WizardFirstMessageStep({
  entry,
  account,
  onConfigured,
  onArrived,
}: {
  entry: ChannelEntry;
  account: ConnectorAccountConfig;
  onConfigured: (config: ChannelConfig) => void;
  /** 第一条到了（或只发不收不用等）：向导把页脚换成「完成」。 */
  onArrived: () => void;
}) {
  const { t } = useTranslation("kb");
  const channel = t(`channel.flow.${entry.kind}.name`);
  const sendOnly = entry.direction === "sendOnly";
  const message = useFirstMessage(entry, account, !sendOnly);
  const [state, setState] = message.state;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ChannelFailure | null>(null);
  const done = sendOnly || state.kind !== "waiting";
  useEffect(() => {
    if (done) onArrived();
  }, [done, onArrived]);

  if (sendOnly) {
    return (
      <Center icon={<Check size={22} />} title={t("channel.wizard.first.webhookTitle")}>
        {t("channel.wizard.first.webhookHint")}
      </Center>
    );
  }
  if (state.kind === "waiting") {
    return (
      <Center
        icon={<MessageCircle size={22} />}
        title={t("channel.wizard.first.waitTitle", { channel })}
      >
        <p>
          {t(
            entry.direction === "replyOnly"
              ? "channel.wizard.first.waitReplyOnly"
              : "channel.wizard.first.waitHint",
          )}
        </p>
        <p className="mt-2.5 inline-flex items-center gap-1.5 text-fg-subtle" role="status">
          <Loader2 size={12} className="animate-spin" />
          {t("channel.wizard.first.waited", { seconds: message.waited })}
        </p>
      </Center>
    );
  }

  const approve = (peer: PendingPeer) => {
    setBusy(true);
    setError(null);
    approvePeer(peer.account_id, peer.peer_id)
      .then((saved) => {
        onConfigured(saved);
        setState({ kind: "arrived", approved: true });
      })
      .catch((reason) => setError(channelFailureOf(reason)))
      .finally(() => setBusy(false));
  };

  return (
    <Center icon={<Check size={22} />} title={t("channel.wizard.first.gotTitle")}>
      {state.kind === "pending" && (
        <div className={`${RC_ROW_CLASS} mt-1 text-left`}>
          <span className={`${RC_BRAND_CLASS} h-7 w-7`}>
            <MessageCircle size={14} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-caption text-fg">
              {state.peer.peer_id}
            </span>
            <span className="block text-caption text-fg-muted">
              {t("channel.wizard.first.askHint")}
            </span>
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => approve(state.peer)}
            className={CHAT_BUTTON_PRIMARY_CLASS}
          >
            {t("channel.detail.allow")}
          </button>
        </div>
      )}
      {state.kind === "arrived" && (
        <p>
          {t(
            state.approved ? "channel.wizard.first.approved" : "channel.wizard.first.autoApproved",
          )}
        </p>
      )}
      {error && <ChannelErrorNotice failure={error} className="mt-3 text-left" />}
    </Center>
  );
}

/** 轮询这个账号的待放行记录，同时听宿主写渠道对话的事件；拿到第一个信号就停。 */
function useFirstMessage(entry: ChannelEntry, account: ConnectorAccountConfig, active: boolean) {
  const state = useState<FirstMessage>({ kind: "waiting" });
  const [current, setState] = state;
  const [waited, setWaited] = useState(0);
  const waiting = active && current.kind === "waiting";

  useEffect(() => {
    if (!waiting) return;
    let disposed = false;
    const mine = (peer: PendingPeer) =>
      peer.provider === account.provider && peer.account_id === account.account_id;
    const check = () => {
      getPendingPeers()
        .then((peers) => {
          const peer = peers.find(mine);
          if (!disposed && peer) setState({ kind: "pending", peer });
        })
        .catch((reason) => logger.warn("[remote-control] first message poll failed", reason));
    };
    check();
    const poll = setInterval(check, FIRST_MESSAGE_POLL_MS);
    const tick = setInterval(() => setWaited((value) => value + 1), TICK_MS);
    let unlisten: (() => void) | null = null;
    // 自动放行的会话不经过待放行列表：宿主落库第一条入站时广播渠道对话变化，按 provider 认。
    listenHostEvent(EVENT.HOST.CHANNEL_THREAD_CHANGED, (event) => {
      if (channelKindFromThreadId(event.payload.thread_id) === entry.kind) {
        setState((previous) =>
          previous.kind === "waiting" ? { kind: "arrived", approved: false } : previous,
        );
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((reason) => logger.warn("[remote-control] first message listen failed", reason));
    return () => {
      disposed = true;
      clearInterval(poll);
      clearInterval(tick);
      unlisten?.();
    };
  }, [waiting, account.provider, account.account_id, entry.kind, setState]);

  return { state, waited };
}

function Center({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex max-w-md flex-col items-center pt-12 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-chat-block text-fg-secondary">
        {icon}
      </span>
      <h3 className="mt-4 text-subtitle font-semibold text-fg">{title}</h3>
      <div className="mt-1.5 w-full text-caption text-fg-muted">{children}</div>
    </div>
  );
}
