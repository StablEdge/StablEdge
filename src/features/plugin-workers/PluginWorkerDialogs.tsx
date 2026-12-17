import { useTranslation } from "react-i18next";
import { formatPluginPermissionLabel } from "../../entities/knowledge-plugin/permissionLabels";
import type { GlobalWorkerManifest, PluginRequestedPermission } from "../../platform/pluginWorkers";
import { AutoGrowTextarea } from "../../shared/ui/AutoGrowTextarea";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { ManifestPreview } from "./PluginWorkerUi";
import { WorkerPolicyGrantDialog, type PendingPolicy } from "./WorkerPolicyGrantDialog";

export {
  WorkerPolicyGrantDialog,
  type PendingPolicy,
  type PolicyGrantSubject,
} from "./WorkerPolicyGrantDialog";

const PUBLIC_KEY_MIN_ROWS = 3;
const PUBLIC_KEY_MAX_ROWS = 10;

/** 授予时附一句白话说明的权限 → 说明文案 key。 */
const PERMISSION_GRANT_HINT_KEY: Record<string, string> = {
  "agent.events": "pluginWorkers.permission.agentEventsHint",
};

export interface PendingWorkerInstall {
  packagePath: string;
  manifest: GlobalWorkerManifest;
}

export interface PendingPermission {
  pluginId: string;
  workerId: string;
  permission: string;
  scope: PluginRequestedPermission["scope"];
}

interface Props {
  install: PendingWorkerInstall | null;
  publisherKey: string;
  developerMode: boolean;
  policy: PendingPolicy | null;
  permission: PendingPermission | null;
  busy: string | null;
  setInstall: (value: PendingWorkerInstall | null) => void;
  setPublisherKey: (value: string) => void;
  setDeveloperMode: (value: boolean) => void;
  setPolicy: (value: PendingPolicy | null) => void;
  setPermission: (value: PendingPermission | null) => void;
  confirmInstall: () => void;
  confirmPolicy: (value: PendingPolicy) => void;
  confirmPermission: (value: PendingPermission) => void;
}

export function PluginWorkerDialogs(props: Props) {
  const { t } = useTranslation("workspace");
  const { t: tKb } = useTranslation("kb");
  return (
    <>
      {props.install && (
        <PreviewConfirmDialog
          title={t("pluginWorkers.install.previewTitle")}
          description={t("pluginWorkers.install.previewDescription")}
          cancelLabel={t("pluginWorkers.cancel")}
          confirmLabel={t("pluginWorkers.install.confirm")}
          confirming={props.busy === "install"}
          acknowledgement={
            props.developerMode ? t("pluginWorkers.install.developerAcknowledgement") : undefined
          }
          danger={props.developerMode}
          onCancel={() => props.setInstall(null)}
          onConfirm={props.confirmInstall}
        >
          <ManifestPreview manifest={props.install.manifest} t={t} />
          <label className="mt-4 block text-caption text-fg-muted">
            {t("pluginWorkers.install.publicKey")}
            {/* PEM 公钥有多行：自动长高到 10 行，再长才滚动。 */}
            <AutoGrowTextarea
              value={props.publisherKey}
              onValueChange={props.setPublisherKey}
              minRows={PUBLIC_KEY_MIN_ROWS}
              maxRows={PUBLIC_KEY_MAX_ROWS}
              spellCheck={false}
              placeholder={t("pluginWorkers.install.publicKeyPlaceholder")}
              className="mt-1 w-full break-all rounded-lg border border-line bg-surface-elevated px-3 py-2 font-mono text-caption text-fg"
            />
          </label>
          <label className="mt-3 flex items-center gap-2 text-caption text-fg">
            <input
              type="checkbox"
              checked={props.developerMode}
              onChange={(event) => props.setDeveloperMode(event.target.checked)}
            />
            {t("pluginWorkers.install.developerMode")}
          </label>
        </PreviewConfirmDialog>
      )}

      {props.policy && (
        <WorkerPolicyGrantDialog
          pending={props.policy}
          confirming={props.busy?.startsWith("policy:") ?? false}
          onCancel={() => props.setPolicy(null)}
          onConfirm={() => props.confirmPolicy(props.policy!)}
        />
      )}

      {props.permission && (
        <PreviewConfirmDialog
          title={t("pluginWorkers.permission.title")}
          description={t("pluginWorkers.permission.description")}
          cancelLabel={t("pluginWorkers.cancel")}
          confirmLabel={t("pluginWorkers.policy.grant")}
          confirming={props.busy?.startsWith("permission:") ?? false}
          onCancel={() => props.setPermission(null)}
          onConfirm={() => props.confirmPermission(props.permission!)}
        >
          <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2 text-caption">
            <dt className="text-fg-muted">{t("pluginWorkers.plugin")}</dt>
            <dd>{props.permission.pluginId}</dd>
            <dt className="text-fg-muted">{t("pluginWorkers.worker")}</dt>
            <dd>{props.permission.workerId}</dd>
            <dt className="text-fg-muted">{t("pluginWorkers.permissions")}</dt>
            {/* 授权是安全决策：可读名之外始终并列原始机器码。 */}
            <dd>
              {formatPluginPermissionLabel(props.permission.permission, tKb)}{" "}
              <span className="font-mono text-fg-muted">({props.permission.permission})</span>
            </dd>
            <dt className="text-fg-muted">{t("pluginWorkers.scope")}</dt>
            <dd className="break-all font-mono">{JSON.stringify(props.permission.scope ?? {})}</dd>
          </dl>
          {PERMISSION_GRANT_HINT_KEY[props.permission.permission] && (
            <p className="mt-3 text-caption text-fg-muted">
              {t(PERMISSION_GRANT_HINT_KEY[props.permission.permission])}
            </p>
          )}
        </PreviewConfirmDialog>
      )}
    </>
  );
}
