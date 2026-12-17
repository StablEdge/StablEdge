import { KeyRound, Loader2, Save, Trash2 } from "../../shared/ui/icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { ACTION_BTN_CLASS } from "../../components/Skills/SkillCatalogCard";
import {
  beginPluginOAuth,
  deletePluginCredential,
  deletePluginOAuthClientSecret,
  disconnectPluginOAuth,
  listPluginCredentials,
  setPluginCredential,
  setPluginOAuthClientSecret,
} from "./api";
import { permissionFailureContext } from "./pluginPanelShared";
import type { PluginCredentialStatus } from "../../generated/commands";
import { logger } from "../../platform/log";

export function PluginCredentials({
  plugin,
  disabled,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
}) {
  const { t } = useTranslation("kb");
  const [statuses, setStatuses] = useState<PluginCredentialStatus[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [changing, setChanging] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [operationError, setOperationError] = useState(false);
  const activeRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      setStatuses(await listPluginCredentials(plugin.pluginId));
      setFailed(false);
    } catch (reason) {
      logger.error("plugin credential status load failed", {
        pluginId: plugin.pluginId,
        ...permissionFailureContext(reason),
      });
      setFailed(true);
    }
  }, [plugin.pluginId]);

  useEffect(() => {
    activeRef.current = true;
    setValues({});
    setOperationError(false);
    void refresh();
    return () => {
      activeRef.current = false;
    };
  }, [plugin.pluginId, refresh]);

  const update = async (credentialId: string) => {
    const secret = values[credentialId] ?? "";
    if (!secret) return;
    setChanging(credentialId);
    setOperationError(false);
    try {
      await setPluginCredential(plugin.pluginId, credentialId, secret);
      setValues((current) => ({ ...current, [credentialId]: "" }));
      await refresh();
    } catch (reason) {
      logger.error("plugin credential save failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  const remove = async (credentialId: string) => {
    setChanging(credentialId);
    setOperationError(false);
    try {
      await deletePluginCredential(plugin.pluginId, credentialId);
      await refresh();
    } catch (reason) {
      logger.error("plugin credential delete failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  const saveClientSecret = async (credentialId: string) => {
    const secret = values[credentialId] ?? "";
    if (!secret) return;
    setChanging(credentialId);
    setOperationError(false);
    try {
      await setPluginOAuthClientSecret(plugin.pluginId, credentialId, secret);
      setValues((current) => ({ ...current, [credentialId]: "" }));
      await refresh();
    } catch (reason) {
      logger.error("plugin OAuth client secret save failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  const deleteClientSecret = async (credentialId: string) => {
    setChanging(credentialId);
    setOperationError(false);
    try {
      await deletePluginOAuthClientSecret(plugin.pluginId, credentialId);
      await refresh();
    } catch (reason) {
      logger.error("plugin OAuth client secret delete failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  const authorize = async (credentialId: string) => {
    setChanging(credentialId);
    setOperationError(false);
    try {
      await beginPluginOAuth(plugin.pluginId, credentialId);
      for (let attempt = 0; attempt < 120; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        if (!activeRef.current) break;
        const next = await listPluginCredentials(plugin.pluginId);
        setStatuses(next);
        const current = next.find((item) => item.credential_id === credentialId);
        if (current?.oauth?.authorized || current?.oauth?.needs_reauthorization) break;
      }
    } catch (reason) {
      logger.error("plugin OAuth authorization failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  const disconnectOAuth = async (credentialId: string) => {
    setChanging(credentialId);
    setOperationError(false);
    try {
      await disconnectPluginOAuth(plugin.pluginId, credentialId);
      await refresh();
    } catch (reason) {
      logger.error("plugin OAuth disconnect failed", {
        pluginId: plugin.pluginId,
        credentialId,
        ...permissionFailureContext(reason),
      });
      setOperationError(true);
    } finally {
      setChanging(null);
    }
  };

  return (
    <section className="space-y-2 rounded-lg border border-border-subtle p-3">
      <div className="flex items-center gap-2 text-caption font-medium text-fg">
        <KeyRound size={14} />
        {t("plugins.credentials.title")}
      </div>
      <p className="text-micro text-fg-subtle">{t("plugins.credentials.hint")}</p>
      {operationError && (
        <p className="text-caption text-danger">{t("plugins.credentials.updateError")}</p>
      )}
      {failed ? (
        <p className="text-caption text-danger">{t("plugins.credentials.loadError")}</p>
      ) : (
        (plugin.credentials ?? []).map((credential) => {
          const status = statuses.find((item) => item.credential_id === credential.id);
          const pending = changing === credential.id;
          if (credential.kind === "oauth2") {
            const oauth = status?.oauth;
            const confidential =
              credential.clientAuth !== undefined && credential.clientAuth !== "none";
            const stateLabel = oauth?.needs_reauthorization
              ? t("plugins.credentials.reauthRequired")
              : oauth?.authorized
                ? t("plugins.credentials.authorized")
                : t("plugins.credentials.unauthorized");
            return (
              <div key={credential.id} className="space-y-2">
                <div className="flex items-center justify-between text-caption">
                  <span>{credential.label}</span>
                  <span className={oauth?.authorized ? "text-success" : "text-fg-subtle"}>
                    {stateLabel}
                  </span>
                </div>
                {oauth?.expires_at && (
                  <p className="text-micro text-fg-subtle">
                    {t("plugins.credentials.expiresAt", {
                      time: new Date(oauth.expires_at * 1000).toLocaleString(),
                    })}
                  </p>
                )}
                {Object.entries(oauth?.metadata ?? {}).map(([name, value]) => (
                  <p key={name} className="text-micro text-fg-subtle">
                    {t("plugins.credentials.metadata", { name })}{" "}
                    <span className="select-all font-mono">{value}</span>
                  </p>
                ))}
                {confidential && (
                  <div className="flex gap-2">
                    <input
                      id={`plugin-credential-${credential.id}`}
                      type="password"
                      autoComplete="new-password"
                      value={values[credential.id] ?? ""}
                      onChange={(event) =>
                        setValues((current) => ({
                          ...current,
                          [credential.id]: event.target.value,
                        }))
                      }
                      disabled={disabled || pending}
                      className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-caption"
                      placeholder={t("plugins.credentials.clientSecretPlaceholder")}
                    />
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      disabled={disabled || pending || !(values[credential.id] ?? "")}
                      onClick={() => void saveClientSecret(credential.id)}
                    >
                      <Save size={14} />
                      {t("plugins.credentials.save")}
                    </button>
                    {oauth?.client_secret_configured && (
                      <button
                        type="button"
                        className={ACTION_BTN_CLASS}
                        disabled={disabled || pending}
                        onClick={() => void deleteClientSecret(credential.id)}
                      >
                        <Trash2 size={14} />
                        {t("plugins.credentials.delete")}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={ACTION_BTN_CLASS}
                    disabled={
                      disabled || pending || (confidential && !oauth?.client_secret_configured)
                    }
                    onClick={() => void authorize(credential.id)}
                  >
                    {pending && <Loader2 size={14} className="animate-spin" />}
                    {oauth?.authorized
                      ? t("plugins.credentials.reauthorize")
                      : t("plugins.credentials.authorize")}
                  </button>
                  {(oauth?.authorized || oauth?.needs_reauthorization) && (
                    <button
                      type="button"
                      className={ACTION_BTN_CLASS}
                      disabled={disabled || pending}
                      onClick={() => void disconnectOAuth(credential.id)}
                    >
                      {t("plugins.credentials.disconnect")}
                    </button>
                  )}
                </div>
              </div>
            );
          }
          return (
            <div key={credential.id} className="space-y-1.5">
              <div className="flex items-center justify-between text-caption">
                <label htmlFor={`plugin-credential-${credential.id}`}>{credential.label}</label>
                <span className={status?.configured ? "text-success" : "text-fg-subtle"}>
                  {status?.configured
                    ? t("plugins.credentials.configured")
                    : t("plugins.credentials.notConfigured")}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  id={`plugin-credential-${credential.id}`}
                  type="password"
                  autoComplete="new-password"
                  value={values[credential.id] ?? ""}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      [credential.id]: event.target.value,
                    }))
                  }
                  disabled={disabled || pending}
                  className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-caption"
                  placeholder={t("plugins.credentials.secretPlaceholder")}
                />
                <button
                  type="button"
                  className={ACTION_BTN_CLASS}
                  disabled={disabled || pending || !(values[credential.id] ?? "")}
                  onClick={() => void update(credential.id)}
                >
                  {pending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  {t("plugins.credentials.save")}
                </button>
                {status?.configured && (
                  <button
                    type="button"
                    className={ACTION_BTN_CLASS}
                    disabled={disabled || pending}
                    onClick={() => void remove(credential.id)}
                  >
                    <Trash2 size={14} />
                    {t("plugins.credentials.delete")}
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}
