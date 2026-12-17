import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Server, Trash2, X } from "../../../../shared/ui/icons";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import type { RemoteHostGrant } from "../../../../generated/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { CMD } from "../../../../platform/commands";
import { requireAccountScopeToken } from "../../../../platform/accountScope";
import { SettingsActionButton, SettingsSection } from "../../ui/SettingsRows";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";

const INPUT_CLASS =
  "min-w-0 rounded-chat-control bg-chat-field px-2 py-1 font-mono text-caption text-fg outline-none placeholder:text-fg-subtle focus:bg-chat-field-focus";
const CHIP_CLASS =
  "inline-flex items-center gap-1 rounded-chat-tag bg-chat-inset px-1.5 font-mono text-micro text-fg";
const ICON_BUTTON =
  "shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-chat-hover hover:text-danger";
const ICON_SIZE = 14;
const CHIP_ICON_SIZE = 10;

function HostRow({
  host,
  onSetAllowed,
  onRevoke,
}: {
  host: RemoteHostGrant;
  onSetAllowed: (profileId: string, names: string[]) => Promise<void>;
  onRevoke: (profileId: string) => Promise<void>;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const confirmRevoke = async () => {
    setRevoking(true);
    try {
      await onRevoke(host.profileId);
    } finally {
      setRevoking(false);
      setConfirming(false);
    }
  };

  const add = async () => {
    const name = draft.trim().toUpperCase();
    if (!name || host.allowed.includes(name)) return;
    await onSetAllowed(host.profileId, [...host.allowed, name]);
    setDraft("");
  };

  return (
    <div className="space-y-2 px-4 py-2.5" data-testid="secret-env-remote-host">
      <div className="flex items-center gap-2">
        <Server size={ICON_SIZE} className="shrink-0 text-fg-muted" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-body font-medium text-fg">{host.target}</div>
          <div className="truncate text-caption text-fg-muted">
            {t("agent.secretEnv.remote.grantedAt", {
              time: new Date(host.grantedAtMs).toLocaleString(),
            })}
          </div>
        </div>
        <button
          type="button"
          title={t("agent.secretEnv.remote.revoke")}
          aria-label={t("agent.secretEnv.remote.revoke")}
          onClick={() => setConfirming(true)}
          className={ICON_BUTTON}
        >
          <Trash2 size={ICON_SIZE} />
        </button>
      </div>
      {confirming && (
        <ConfirmModal
          title={t("agent.secretEnv.remote.confirmRevokeTitle")}
          message={t("agent.secretEnv.remote.confirmRevokeMessage", { target: host.target })}
          confirmLabel={t("agent.secretEnv.remote.confirmRevoke")}
          confirming={revoking}
          onConfirm={() => void confirmRevoke()}
          onCancel={() => setConfirming(false)}
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {host.allowed.length === 0 ? (
          <span className="text-caption text-fg-subtle">
            {t("agent.secretEnv.remote.emptyAllowed")}
          </span>
        ) : (
          host.allowed.map((name) => (
            <span key={name} className={CHIP_CLASS}>
              {name}
              <button
                type="button"
                aria-label={t("agent.secretEnv.remote.removeName", { name })}
                onClick={() =>
                  void onSetAllowed(
                    host.profileId,
                    host.allowed.filter((item) => item !== name),
                  )
                }
                className="text-fg-muted hover:text-danger"
              >
                <X size={CHIP_ICON_SIZE} />
              </button>
            </span>
          ))
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
          aria-label={t("agent.secretEnv.remote.addName")}
          placeholder={t("agent.secretEnv.remote.addName")}
          className={`${INPUT_CLASS} w-56`}
        />
        <SettingsActionButton inline disabled={!draft.trim()} onClick={() => void add()}>
          {t("agent.secretEnv.add")}
        </SettingsActionButton>
      </div>
    </div>
  );
}

/**
 * 密钥用于 SSH 远端命令（0.4.5 §二十三）：已授权的主机与各自的变量白名单。
 * 主机只能在对话授权卡上首次加入；这里只能调整白名单或撤销。命令里有白名单外的变量会被整条拒绝。
 */
export function SecretEnvRemoteHostsSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const [hosts, setHosts] = useState<RemoteHostGrant[]>([]);

  const load = useCallback(async () => {
    try {
      setHosts(await invokeCmd(CMD.SECRET_ENV_REMOTE_HOSTS_LIST, {}));
    } catch (e) {
      onError(String(e));
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const setAllowed = async (profileId: string, names: string[]) => {
    try {
      const saved = await invokeCmd(CMD.SECRET_ENV_REMOTE_SET_ALLOWED, {
        profileId,
        names,
        scopeToken: requireAccountScopeToken(),
      });
      setHosts((prev) => prev.map((host) => (host.profileId === profileId ? saved : host)));
    } catch (e) {
      onError(String(e));
    }
  };

  const revoke = async (profileId: string) => {
    try {
      await invokeCmd(CMD.SECRET_ENV_REMOTE_REVOKE, {
        profileId,
        scopeToken: requireAccountScopeToken(),
      });
      setHosts((prev) => prev.filter((host) => host.profileId !== profileId));
    } catch (e) {
      onError(String(e));
    }
  };

  return (
    <SettingsSection
      icon={<Server size={ICON_SIZE} />}
      title={t("agent.secretEnv.remote.title")}
      description={
        <SettingsDescMore
          text={t("agent.secretEnv.remote.description")}
          title={t("agent.secretEnv.remote.title")}
          detail={t("agent.secretEnv.remote.descriptionDetail")}
        />
      }
    >
      {hosts.length === 0 ? (
        <div className="px-4 py-3 text-caption text-fg-subtle">
          {t("agent.secretEnv.remote.empty")}
        </div>
      ) : (
        hosts.map((host) => (
          <HostRow key={host.profileId} host={host} onSetAllowed={setAllowed} onRevoke={revoke} />
        ))
      )}
    </SettingsSection>
  );
}
