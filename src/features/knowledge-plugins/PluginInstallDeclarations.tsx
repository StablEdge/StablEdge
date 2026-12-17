import { useTranslation } from "react-i18next";
import type { PluginManifest } from "../../generated/commands";
import { declaredNetworkAccess } from "./pluginInstallPreviewModel";
import { PluginInstallReviewCard } from "./PluginInstallReviewCard";

const LIST_SEPARATOR = "、";
const DEFAULT_CREDENTIAL_KIND = "static";

export interface PluginInstallDeclarationsProps {
  manifest: PluginManifest;
  /** 执行策略为 trusted 的 Worker id；审阅框的确认项也用它，由调用方算好传入。 */
  trustedWorkers: readonly string[];
}

/** 联网范围、受信任 Worker、后台触发器、凭据：各一张卡片，排在权限分组后面。 */
export function PluginInstallDeclarations({
  manifest,
  trustedWorkers,
}: PluginInstallDeclarationsProps) {
  const { t } = useTranslation("kb");
  const { t: tTasks } = useTranslation("tasks");
  const networkAccess = declaredNetworkAccess(manifest);
  const backgroundTriggers = manifest.triggers ?? [];
  const credentials = manifest.credentials ?? [];
  return (
    <>
      {networkAccess.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.install.networkAccess")}>
          <p className="break-all text-fg">{networkAccess.join(LIST_SEPARATOR)}</p>
        </PluginInstallReviewCard>
      )}
      {trustedWorkers.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.install.trustedWorkers")}>
          <p className="break-all text-warning">{trustedWorkers.join(LIST_SEPARATOR)}</p>
        </PluginInstallReviewCard>
      )}
      {backgroundTriggers.length > 0 && (
        <PluginInstallReviewCard title={tTasks("form.schedule")}>
          <div className="space-y-1 text-fg">
            {backgroundTriggers.map((trigger) => (
              <div key={trigger.id}>
                {trigger.id} · {trigger.kind} · {trigger.worker}/{trigger.operation}
                {trigger.minimum_interval_seconds
                  ? ` · ≥ ${trigger.minimum_interval_seconds}s`
                  : ""}
              </div>
            ))}
          </div>
        </PluginInstallReviewCard>
      )}
      {credentials.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.credentials.title")}>
          <div className="space-y-1 text-fg">
            {credentials.map((credential) => (
              <div key={credential.id} className="space-y-0.5">
                <div>
                  {credential.label} · {credential.kind ?? DEFAULT_CREDENTIAL_KIND} ·{" "}
                  {credential.worker} · {credential.injection.location}:{credential.injection.name}{" "}
                  · {credential.allowed_origins.join(", ")}
                </div>
                {credential.oauth2 && (
                  <div className="text-fg-subtle">
                    {t("plugins.credentials.previewOAuth", {
                      authorizationEndpoint: credential.oauth2.authorization_endpoint,
                      tokenEndpoint: credential.oauth2.token_endpoint,
                      callbackMode: credential.oauth2.callback_mode,
                      scopes:
                        credential.oauth2.scopes.join(" ") || t("plugins.credentials.noScopes"),
                    })}
                  </div>
                )}
              </div>
            ))}
            <p className="text-fg-subtle">{t("plugins.credentials.previewHint")}</p>
          </div>
        </PluginInstallReviewCard>
      )}
    </>
  );
}
