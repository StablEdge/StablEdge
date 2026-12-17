/**
 * 专注栏下方的「远程投送」设置：选一个远端控制账号和已放行的会话，再定只认哪些发送人。
 * 微信这类只能回复的渠道不列（发不出主动消息）。专注中不能改。
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { ConnectorAccountConfig, FocusRemoteSender } from "../../../generated/commands";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { PROACTIVE_SEND, useIngressAccounts } from "../../remote-control/ingress/ingressAccounts";
import {
  addSender,
  providerName,
  remoteBlocker,
  senderLabel,
  type FocusRemoteConfig,
} from "../focusRemote";
import { Row, SETTINGS_CARD, Switch } from "./FocusSettingControls";

const SELECT =
  "max-w-40 truncate rounded-md border border-line bg-surface px-1.5 py-0.5 text-caption text-fg outline-none";
const CHIP = "flex items-center gap-0.5 rounded-full border border-line px-1.5";

const accountKey = (a: Pick<ConnectorAccountConfig, "provider" | "account_id">) =>
  `${a.provider}\n${a.account_id}`;

const useRemoteAccounts = () => useIngressAccounts(PROACTIVE_SEND);

function RecentSenders({
  value,
  onPick,
}: {
  value: FocusRemoteConfig;
  onPick: (sender: FocusRemoteSender) => void;
}) {
  const { t } = useTranslation("chat");
  const [list, setList] = useState<FocusRemoteSender[] | null>(null);
  useEffect(() => {
    invokeCmd(CMD.FOCUS_REMOTE_RECENT_SENDERS, {
      provider: value.provider,
      accountId: value.accountId,
      peerId: value.peerId,
    })
      .then(setList)
      .catch((error) => {
        logger.warn("focus remote recent senders failed:", error);
        setList([]);
      });
  }, [value.provider, value.accountId, value.peerId]);
  const fresh = (list ?? []).filter((s) => !value.senders.some((x) => x.id === s.id));
  if (list === null) return null;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md border border-line bg-surface px-2 py-1">
      {fresh.length === 0 ? (
        <span className="text-fg-subtle">{t("focus.remote.noRecentSenders")}</span>
      ) : (
        fresh.map((sender) => (
          <button
            key={sender.id}
            type="button"
            onClick={() => onPick(sender)}
            className="flex items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-active"
          >
            <span className="text-fg">
              {senderLabel({ id: sender.id, name: sender.name ?? undefined })}
            </span>
            <span className="truncate font-mono text-micro text-fg-subtle">{sender.id}</span>
          </button>
        ))
      )}
    </div>
  );
}

export function FocusRemoteSettings({
  value,
  onChange,
}: {
  value: FocusRemoteConfig;
  onChange: (value: FocusRemoteConfig) => void;
}) {
  const { t } = useTranslation("chat");
  const { accounts, loaded } = useRemoteAccounts();
  const [picking, setPicking] = useState(false);
  const selected = useMemo(
    () => accounts.find((a) => accountKey(a) === `${value.provider}\n${value.accountId}`),
    [accounts, value.provider, value.accountId],
  );
  const peers = selected?.outbound_peer_allowlist ?? [];
  const peerChosen = value.peerId !== "" && peers.some((p) => p.peer_id === value.peerId);
  const blocker = remoteBlocker(value);

  return (
    <div className={SETTINGS_CARD}>
      <Row label={t("focus.remote.title")}>
        <Switch
          checked={value.enabled}
          label={t("focus.remote.title")}
          onChange={(enabled) => onChange({ ...value, enabled })}
        />
        {value.enabled ? (
          <>
            <select
              value={selected ? accountKey(selected) : ""}
              onChange={(event) => {
                const account = accounts.find((a) => accountKey(a) === event.target.value);
                setPicking(false);
                onChange({
                  ...value,
                  provider: account?.provider ?? "",
                  accountId: account?.account_id ?? "",
                  peerId: "",
                  peerLabel: undefined,
                  senders: [],
                });
              }}
              aria-label={t("focus.remote.account")}
              className={SELECT}
            >
              <option value="">{t("focus.remote.account")}</option>
              {accounts.map((a) => (
                <option key={accountKey(a)} value={accountKey(a)}>
                  {`${providerName(a.provider, t)} · ${a.account_id}`}
                </option>
              ))}
            </select>
            <select
              value={peerChosen ? value.peerId : ""}
              disabled={!selected}
              onChange={(event) => {
                const peer = peers.find((p) => p.peer_id === event.target.value);
                setPicking(false);
                onChange({
                  ...value,
                  peerId: peer?.peer_id ?? "",
                  peerLabel: peer?.label ?? undefined,
                  senders: [],
                });
              }}
              aria-label={t("focus.remote.peer")}
              className={SELECT}
            >
              <option value="">{t("focus.remote.peer")}</option>
              {peers.map((p) => (
                <option key={p.peer_id} value={p.peer_id} title={p.peer_id}>
                  {p.label ?? p.peer_id}
                </option>
              ))}
            </select>
            <span className="text-fg-subtle">
              {loaded && accounts.length === 0
                ? t("focus.remote.noAccounts")
                : t("focus.remote.peerHint")}
            </span>
          </>
        ) : (
          <span className="text-fg-secondary">{t("focus.remote.offHint")}</span>
        )}
      </Row>
      {value.enabled && (
        <>
          <Row label={t("focus.remote.senders")}>
            <Switch
              checked={value.sendersOnly}
              label={t("focus.remote.senders")}
              onChange={(sendersOnly) => onChange({ ...value, sendersOnly })}
            />
            {value.sendersOnly &&
              value.senders.map((sender) => (
                <span key={sender.id} title={sender.id} className={`${CHIP} text-fg`}>
                  {senderLabel(sender)}
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...value,
                        senders: value.senders.filter((s) => s.id !== sender.id),
                      })
                    }
                    aria-label={t("focus.remote.removeSender", { name: senderLabel(sender) })}
                    className="text-fg-subtle hover:text-fg"
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            {value.sendersOnly && (
              <button
                type="button"
                disabled={!peerChosen}
                onClick={() => setPicking((open) => !open)}
                aria-expanded={picking}
                className={`${CHIP} border-dashed text-fg-subtle hover:text-fg disabled:opacity-50`}
              >
                <Plus size={10} />
                {t("focus.remote.pickSender")}
              </button>
            )}
            <span className={value.sendersOnly ? "text-fg-subtle" : "text-warning"}>
              {t(value.sendersOnly ? "focus.remote.sendersHint" : "focus.remote.anyoneWarning")}
            </span>
          </Row>
          {picking && value.sendersOnly && peerChosen && (
            <Row label="">
              <RecentSenders
                value={value}
                onPick={(sender) =>
                  onChange({
                    ...value,
                    senders: addSender(value.senders, {
                      id: sender.id,
                      name: sender.name ?? undefined,
                    }),
                  })
                }
              />
            </Row>
          )}
          <Row label="">
            <span className="min-w-0 flex-1 text-fg-subtle">
              {t("focus.remote.pushHint")}
              <br />
              {t("focus.remote.codeHint")}
            </span>
          </Row>
          {blocker && (
            <Row label="">
              <span className="text-warning">
                {t(blocker === "peer" ? "focus.remote.needPeer" : "focus.remote.needSenders")}
              </span>
            </Row>
          )}
        </>
      )}
    </div>
  );
}
