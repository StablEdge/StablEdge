/**
 * remote 节点配置：选远端控制账号与已放行会话，正文可留空走上游文本。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { sendsWithoutConversation } from "../../../remote-control/channelCatalog";
import { INPUT_CLASS, LABEL_CLASS } from "../fieldStyles";
import {
  parseRemoteAccountKey,
  remoteAccountKey as accountKey,
  remoteAccountLabel as accountLabel,
  useRemoteAccounts,
} from "../useRemoteAccounts";

interface FieldsProps {
  config: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}

export function ConfigFieldsRemote({ config, onChange }: FieldsProps) {
  const { t } = useTranslation("tasks");
  const { accounts, hiddenReplyOnly, loaded } = useRemoteAccounts();

  const selectedKey =
    config.provider && config.accountId
      ? accountKey({ provider: String(config.provider), account_id: String(config.accountId) })
      : "";
  const selected = useMemo(
    () => accounts.find((account) => accountKey(account) === selectedKey),
    [accounts, selectedKey],
  );
  const peers = selected?.outbound_peer_allowlist ?? [];
  const peerId = String(config.peerId ?? "");
  const chosenPeer = peers.find((peer) => peer.peer_id === peerId);
  // 会话可能在放行名单里被移除，而任务图存的是 peer_id。此时下拉会静默显示成"未选择"，
  // 不说一声的话用户只会在运行时撞到投递被拒。
  const peerMissing = Boolean(selected) && peerId !== "" && !chosenPeer;
  // 早先存下的微信等需先对话的账号已不在下拉里，同样要说清楚为什么"没选上"。
  const savedProvider = String(config.provider ?? "");
  const savedReplyOnly = savedProvider !== "" && !sendsWithoutConversation(savedProvider);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className={LABEL_CLASS}>{t("form.remoteAccount")}</label>
        <select
          value={selectedKey}
          onChange={(event) => {
            const parsed = parseRemoteAccountKey(event.target.value);
            onChange({
              provider: parsed?.provider ?? "",
              accountId: parsed?.accountId ?? "",
              peerId: "",
            });
          }}
          className={INPUT_CLASS}
        >
          <option value="">{t("form.remoteAccountPlaceholder")}</option>
          {accounts.map((account) => (
            <option key={accountKey(account)} value={accountKey(account)}>
              {accountLabel(account)}
            </option>
          ))}
        </select>
        {loaded && accounts.length === 0 && (
          <p className="mt-1 text-micro text-fg-subtle">{t("form.remoteNoAccounts")}</p>
        )}
        {savedReplyOnly ? (
          <p className="mt-1 text-micro text-warning">
            {t("form.remoteReplyOnlySelected", { provider: savedProvider })}
          </p>
        ) : (
          hiddenReplyOnly && (
            <p className="mt-1 text-micro text-fg-subtle">{t("form.remoteReplyOnlyHidden")}</p>
          )
        )}
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.remotePeer")}</label>
        <select
          value={peerId}
          onChange={(event) => onChange({ peerId: event.target.value })}
          disabled={!selected}
          className={INPUT_CLASS}
        >
          <option value="">{t("form.remotePeerPlaceholder")}</option>
          {peers.map((peer) => (
            <option key={peer.peer_id} value={peer.peer_id} title={peer.peer_id}>
              {peer.label ?? peer.peer_id}
            </option>
          ))}
        </select>
        {selected && peers.length === 0 && (
          <p className="mt-1 text-micro text-fg-subtle">{t("form.remoteNoPeers")}</p>
        )}
        {/* 起过名的会话，原始 ID 仍要露出来，否则同名备注之间无从分辨。 */}
        {chosenPeer?.label && (
          <p data-selectable="true" className="mt-1 break-all font-mono text-micro text-fg-subtle">
            {chosenPeer.peer_id}
          </p>
        )}
        {peerMissing && (
          <p className="mt-1 text-micro text-warning">
            {t("form.remotePeerMissing", { peer: peerId })}
          </p>
        )}
      </div>
      <div>
        <label className={LABEL_CLASS}>{t("form.remoteBody")}</label>
        <textarea
          value={String(config.body ?? "")}
          onChange={(event) => onChange({ body: event.target.value })}
          rows={3}
          className={`${INPUT_CLASS} resize-y`}
        />
      </div>
    </div>
  );
}
