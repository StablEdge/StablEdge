/**
 * 通知目标选择：本机通知 / 远端渠道（复用 remote 节点同一套账号过滤）。
 *
 * 没有可用远端账号时只显示本机通知。手机随行将在后续版本支持，这里不列出。
 */
import { useTranslation } from "react-i18next";
import { INPUT_CLASS } from "../components/fieldStyles";
import {
  parseRemoteAccountKey,
  remoteAccountKey,
  remoteAccountLabel,
  useRemoteAccounts,
} from "../components/useRemoteAccounts";
import { NOTIFY_TARGET_KIND } from "./constants";
import { isRemoteTarget, type NotifyTargetValue } from "./types";
import { TEMPLATE_FIELD_HINT_CLASS } from "./uiConstants";

export function NotifyTargetField({
  value,
  onChange,
}: {
  value: NotifyTargetValue;
  onChange: (value: NotifyTargetValue) => void;
}) {
  const { t } = useTranslation("tasks");
  const { accounts, loaded } = useRemoteAccounts();
  const remote = isRemoteTarget(value) ? value : null;
  const selectedKey = remote
    ? remoteAccountKey({ provider: remote.provider, account_id: remote.accountId })
    : "";
  const selected = accounts.find((account) => remoteAccountKey(account) === selectedKey);
  const peers = selected?.outbound_peer_allowlist ?? [];

  return (
    <div className="flex flex-col gap-2">
      <select
        value={remote ? selectedKey : NOTIFY_TARGET_KIND.LOCAL}
        onChange={(event) => {
          const parsed = parseRemoteAccountKey(event.target.value);
          onChange(
            parsed
              ? { kind: NOTIFY_TARGET_KIND.REMOTE, ...parsed, peerId: "" }
              : { kind: NOTIFY_TARGET_KIND.LOCAL },
          );
        }}
        className={INPUT_CLASS}
      >
        <option value={NOTIFY_TARGET_KIND.LOCAL}>{t("template.target.local")}</option>
        {accounts.map((account) => (
          <option key={remoteAccountKey(account)} value={remoteAccountKey(account)}>
            {t("template.target.remote", { account: remoteAccountLabel(account) })}
          </option>
        ))}
      </select>
      {remote && (
        <select
          value={remote.peerId}
          onChange={(event) => onChange({ ...remote, peerId: event.target.value })}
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
      )}
      {remote && selected && peers.length === 0 && (
        <p className={TEMPLATE_FIELD_HINT_CLASS}>{t("form.remoteNoPeers")}</p>
      )}
      {loaded && accounts.length === 0 && (
        <p className={TEMPLATE_FIELD_HINT_CLASS}>{t("template.target.localOnlyHint")}</p>
      )}
    </div>
  );
}
