import { useTranslation } from "react-i18next";
import { Check, X } from "../../shared/ui/icons";
import type { PendingPeer } from "../../generated/commands";
import { SettingsActionButton } from "../settings/ui/SettingsRows";

/**
 * 待批准会话：接入流程的最后一步，也是唯一可行的一步。
 *
 * 会话名单为空等于谁都不放行（正确的默认值），但用户在聊天软件里看不到自己的
 * chat id，凭空输入等于让人猜。所以让对方先发一条消息——宿主拒绝它、只记下路由
 * 标识（没有消息正文），用户在这里点「允许」。只有设成手动通过的账号会走到这里；
 * 自动档的新会话由宿主直接写进名单。
 */
export function ChannelPendingPeers({
  peers,
  busy,
  onApprove,
  onIgnore,
}: {
  peers: PendingPeer[];
  busy: boolean;
  onApprove: (peer: PendingPeer) => void;
  onIgnore: (peer: PendingPeer) => void;
}) {
  const { t } = useTranslation("kb");

  if (peers.length === 0) {
    return <p className="px-4 py-3.5 text-caption text-fg-muted">{t("channel.pendingEmpty")}</p>;
  }

  return (
    <>
      {peers.map((peer) => (
        <div
          key={`${peer.account_id}:${peer.peer_id}`}
          className="flex items-center gap-3 px-4 py-3.5"
        >
          <div className="min-w-0 flex-1">
            <div className="truncate font-mono text-caption text-fg">{peer.peer_id}</div>
            <p className="mt-0.5 text-caption text-fg-muted">
              {t("channel.pendingMeta", {
                account: peer.account_id,
                type: t(`channel.peerType.${peer.peer_type || "unknown"}`),
                attempts: peer.attempts,
              })}
            </p>
          </div>
          <SettingsActionButton inline disabled={busy} onClick={() => onApprove(peer)}>
            <Check size={14} />
            {t("channel.approvePeer")}
          </SettingsActionButton>
          <button
            type="button"
            aria-label={t("channel.ignorePeer")}
            title={t("channel.ignorePeer")}
            disabled={busy}
            onClick={() => onIgnore(peer)}
            className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </>
  );
}
