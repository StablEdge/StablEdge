import { useTranslation } from "react-i18next";
import { listSupportedLanguageLabels } from "../../entities/knowledge-plugin/i18n";
import type { PluginManifest } from "../../generated/commands";
import type { PluginInstallGrantSelection } from "../../platform/commands";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { summarizeInstallLocations } from "./installLocationSummary";
import { installAcknowledgements } from "./pluginInstallAcknowledgements";
import { PluginInstallDeclarations } from "./PluginInstallDeclarations";
import { PluginInstallIdentity } from "./PluginInstallIdentity";
import { PluginInstallLaunchModeRow } from "./PluginInstallLaunchModeRow";
import type { PluginInstallLaunchMode } from "./pluginInstallLaunchModel";
import { PluginInstallLocations } from "./PluginInstallLocations";
import { PluginInstallPermissions } from "./PluginInstallPermissions";
import { manifestHasWorkspace } from "./pluginInstallPreviewModel";
import { usePluginInstallReview } from "./usePluginInstallReview";

const EMPTY_INSTALL_GRANT_SELECTIONS: PluginInstallGrantSelection[] = [];
const EMPTY_DECLINED_PERMISSIONS: readonly string[] = [];
const TRUSTED_EXECUTION_POLICY = "trusted";
const META_SEPARATOR = " · ";
const LANGUAGE_SEPARATOR = " / ";
const PLATFORM_SEPARATOR = ", ";
const MISSING_VALUE = "—";

export interface PluginInstallPreviewProps {
  manifest: PluginManifest;
  confirming: boolean;
  initialSelectedOptionalPermissions?: PluginInstallGrantSelection[];
  alreadyInstalled?: boolean;
  currentLaunchMode?: PluginInstallLaunchMode | null;
  declinedOptionalPermissions?: readonly string[];
  onCancel: () => void;
  onConfirm: (
    selection: PluginInstallGrantSelection[],
    enableAfterInstall: boolean,
    approveTrustedWorkers: boolean,
    launchMode: PluginInstallLaunchMode | null,
  ) => void;
}

/**
 * 安装前完整面：身份 → 启动方式 → 出现位置 → 权限分组 → 声明卡片 → 次要信息 → 确认项。
 * `alreadyInstalled`：同一插件的同一版本已装好。仍可覆盖重装（与能力页一致），但先提示并须勾选确认。
 * `currentLaunchMode`：重装时的当前启动方式；有主窗口时「启动方式」预选它。
 * `declinedOptionalPermissions`：重装时用户明确拒绝过的 workspace 权限名，外观项不再替用户预勾。
 * `onConfirm` 的第四个参数是选中的启动方式，没有主窗口时为 `null`。
 */
export function PluginInstallPreview({
  manifest,
  confirming,
  initialSelectedOptionalPermissions = EMPTY_INSTALL_GRANT_SELECTIONS,
  alreadyInstalled = false,
  currentLaunchMode = null,
  declinedOptionalPermissions = EMPTY_DECLINED_PERMISSIONS,
  onCancel,
  onConfirm,
}: PluginInstallPreviewProps) {
  const { t } = useTranslation("kb");
  const { t: tWorkspace } = useTranslation("workspace");
  const languageLabels = listSupportedLanguageLabels(manifest.i18n);
  const trustedWorkers = (manifest.workers ?? [])
    .filter((worker) => worker.execution_policy === TRUSTED_EXECUTION_POLICY)
    .map((worker) => worker.id);
  const {
    requiredPermissions,
    selectableOptionalPermissions,
    deferredWorkerPermissions,
    legacyRequiredPermissions,
    selectedOptional,
    setSelectedOptional,
    selection,
    confirmedLaunchMode,
    setLaunchMode,
  } = usePluginInstallReview(
    manifest,
    initialSelectedOptionalPermissions,
    currentLaunchMode,
    declinedOptionalPermissions,
  );
  const requiredCodes = [
    ...requiredPermissions.map((request) => request.permission),
    ...legacyRequiredPermissions,
  ];
  const deferredCodes = deferredWorkerPermissions.map((request) => request.permission);
  // 权限列表里逐行列出的权限：风险说明挂在这些行下面；其余风险由「出现位置」兜底显示。
  const listedPermissions = new Set([
    ...requiredCodes,
    ...selectableOptionalPermissions.map((request) => request.permission),
    ...deferredCodes,
  ]);
  const platforms = manifest.platforms?.join(PLATFORM_SEPARATOR) || MISSING_VALUE;
  const metaParts = [
    ...(languageLabels.length > 0
      ? [`${t("plugins.meta.languages")} ${languageLabels.join(LANGUAGE_SEPARATOR)}`]
      : []),
    `${t("plugins.meta.platforms")} ${platforms}`,
    `${t("plugins.meta.minAppLabel")} ${manifest.minimum_app_version}`,
  ];
  const approveTrustedWorkers = trustedWorkers.length > 0;

  return (
    <PreviewConfirmDialog
      title={t("plugins.install")}
      cancelLabel={tWorkspace("pluginWorkers.cancel")}
      secondaryConfirmLabel={t("plugins.installBtn")}
      confirmLabel={t("plugins.installAndEnableBtn")}
      confirming={confirming}
      framedBody={false}
      acknowledgement={installAcknowledgements({
        t,
        version: manifest.version,
        alreadyInstalled,
        unsigned: !manifest.signature,
        hasWorkspace: manifestHasWorkspace(manifest),
        trustedWorkers,
      })}
      onCancel={onCancel}
      onSecondaryConfirm={() =>
        onConfirm(selection, false, approveTrustedWorkers, confirmedLaunchMode)
      }
      onConfirm={() => onConfirm(selection, true, approveTrustedWorkers, confirmedLaunchMode)}
    >
      <div className="text-caption">
        {alreadyInstalled && (
          <p
            role="status"
            className="mb-4 rounded-lg border border-line px-3 py-2 text-fg-secondary"
          >
            {t("plugins.install.reinstallNotice", { version: manifest.version })}
          </p>
        )}
        <PluginInstallIdentity manifest={manifest} />
        <div aria-hidden className="my-4 h-px bg-line" />
        <div className="space-y-4">
          {confirmedLaunchMode && (
            <PluginInstallLaunchModeRow
              value={confirmedLaunchMode}
              disabled={confirming}
              onChange={setLaunchMode}
            />
          )}
          <PluginInstallLocations manifest={manifest} listedPermissions={listedPermissions} />
          <div className="space-y-2">
            <PluginInstallPermissions
              requiredPermissions={requiredCodes}
              optionalPermissions={selectableOptionalPermissions}
              deferredPermissions={deferredCodes}
              selectedKeys={selectedOptional}
              disabled={confirming}
              sensitivePermissions={summarizeInstallLocations(manifest).sensitivePermissions}
              onToggle={(key, checked) =>
                setSelectedOptional((current) => {
                  const next = new Set(current);
                  if (checked) next.add(key);
                  else next.delete(key);
                  return next;
                })
              }
            />
            <PluginInstallDeclarations manifest={manifest} trustedWorkers={trustedWorkers} />
          </div>
        </div>
        <p className="mt-4 text-caption text-fg-subtle">{metaParts.join(META_SEPARATOR)}</p>
      </div>
    </PreviewConfirmDialog>
  );
}
