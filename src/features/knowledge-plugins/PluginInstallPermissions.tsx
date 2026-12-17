import { useId } from "react";
import { useTranslation } from "react-i18next";
import {
  isWindowAppearancePermission,
  type PluginSensitivePermission,
} from "../../entities/knowledge-plugin/constants";
import { formatPluginPermissionLabel } from "../../entities/knowledge-plugin/permissionLabels";
import type { PluginManifest } from "../../generated/commands";
import { SENSITIVE_RISK_KEY } from "./installPermissionRisk";
import { installGrantKey } from "./pluginInstallPreviewModel";
import { PluginInstallReviewCard } from "./PluginInstallReviewCard";

type RequestedPermission = NonNullable<PluginManifest["requested_permissions"]>[number];

interface PermissionCheckbox {
  checked: boolean;
  disabled: boolean;
  onChange?: (checked: boolean) => void;
}

interface PermissionRowProps {
  permission: string;
  risk?: string;
  /** 不传时这一行没有复选框（Worker 权限在安装后另行授权）。 */
  checkbox?: PermissionCheckbox;
}

function PermissionRow({ permission, risk, checkbox }: PermissionRowProps) {
  const { t } = useTranslation("kb");
  const riskId = useId();
  const label = formatPluginPermissionLabel(permission, t);
  const content = (
    <span className="min-w-0 flex-1">
      {/* 权限 id 靠行尾右对齐，放不下时整段折到下一行。 */}
      <span className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-fg">{label}</span>
        <span className="break-all font-mono text-micro text-fg-subtle">{permission}</span>
      </span>
      {risk && (
        <span id={riskId} className="mt-0.5 block text-caption text-fg-muted">
          {risk}
        </span>
      )}
    </span>
  );
  if (!checkbox) return <li className="flex items-start gap-2">{content}</li>;
  return (
    <li>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={checkbox.checked}
          disabled={checkbox.disabled}
          onChange={(event) => checkbox.onChange?.(event.target.checked)}
          // 可访问名称保持改版前的「可读名 (权限 id)」：id 只是视觉上挪到了行尾，
          // 读屏与按 id 找勾选框的调用方不受影响；风险说明作为描述读出。
          aria-label={`${label} (${permission})`}
          aria-describedby={risk ? riskId : undefined}
          className="mt-0.5"
        />
        {content}
      </label>
    </li>
  );
}

export interface PluginInstallPermissionsProps {
  /** 必需权限（含旧清单 `capabilities` 推出来的），勾上并禁用。 */
  requiredPermissions: readonly string[];
  /** 安装时可勾选的可选权限；窗口外观五项单独成组。 */
  optionalPermissions: readonly RequestedPermission[];
  /** 安装后再授权的 Worker 权限，不带复选框。 */
  deferredPermissions: readonly string[];
  selectedKeys: ReadonlySet<string>;
  disabled: boolean;
  /** 需要风险说明的权限（`summarizeInstallLocations` 的口径）。 */
  sensitivePermissions: readonly PluginSensitivePermission[];
  onToggle: (grantKey: string, checked: boolean) => void;
}

const REQUIRED_CHECKBOX: PermissionCheckbox = { checked: true, disabled: true };

/**
 * 安装审阅框的权限分组：必需 → 窗口外观 → 其余可选 → Worker（安装后授权）。空组不显示；
 * 四组都空时只留一行「必需权限：无」。风险说明挂在对应权限名下面。
 */
export function PluginInstallPermissions({
  requiredPermissions,
  optionalPermissions,
  deferredPermissions,
  selectedKeys,
  disabled,
  sensitivePermissions,
  onToggle,
}: PluginInstallPermissionsProps) {
  const { t } = useTranslation("kb");
  const { t: tWorkspace } = useTranslation("workspace");
  const riskOf = (permission: string): string | undefined => {
    const sensitive = sensitivePermissions.find((code) => code === permission);
    return sensitive ? t(SENSITIVE_RISK_KEY[sensitive]) : undefined;
  };
  const isAppearance = (request: RequestedPermission) =>
    isWindowAppearancePermission(request.permission);
  const appearance = optionalPermissions.filter(isAppearance);
  const otherOptional = optionalPermissions.filter((request) => !isAppearance(request));
  const requiredLabel = t("plugins.install.permissions.required");
  if (requiredPermissions.length + optionalPermissions.length + deferredPermissions.length === 0) {
    return (
      <p className="text-caption text-fg">
        <span className="text-fg-muted">
          {t("plugins.install.locations.groupLabel", { label: requiredLabel })}
        </span>
        {tWorkspace("pluginWorkers.none")}
      </p>
    );
  }
  const optionalRow = (request: RequestedPermission) => {
    const key = installGrantKey(request.permission, request.worker);
    return (
      <PermissionRow
        key={key}
        permission={request.permission}
        risk={riskOf(request.permission)}
        checkbox={{
          checked: selectedKeys.has(key),
          disabled,
          onChange: (checked) => onToggle(key, checked),
        }}
      />
    );
  };
  return (
    <>
      {requiredPermissions.length > 0 && (
        <PluginInstallReviewCard title={requiredLabel}>
          <ul className="space-y-2">
            {requiredPermissions.map((permission) => (
              <PermissionRow
                key={permission}
                permission={permission}
                risk={riskOf(permission)}
                checkbox={REQUIRED_CHECKBOX}
              />
            ))}
          </ul>
        </PluginInstallReviewCard>
      )}
      {appearance.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.install.permissions.windowAppearance")}>
          <ul className="space-y-2">{appearance.map(optionalRow)}</ul>
        </PluginInstallReviewCard>
      )}
      {otherOptional.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.install.permissions.optionalWorkspace")}>
          <ul className="space-y-2">{otherOptional.map(optionalRow)}</ul>
        </PluginInstallReviewCard>
      )}
      {deferredPermissions.length > 0 && (
        <PluginInstallReviewCard title={t("plugins.install.permissions.workerDeferred")}>
          <ul className="space-y-2">
            {deferredPermissions.map((permission) => (
              <PermissionRow key={permission} permission={permission} risk={riskOf(permission)} />
            ))}
          </ul>
          <p className="mt-2 text-fg-subtle">
            {t("plugins.install.permissions.workerDeferredHint")}
          </p>
        </PluginInstallReviewCard>
      )}
    </>
  );
}
