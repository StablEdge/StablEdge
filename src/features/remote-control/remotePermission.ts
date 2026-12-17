import { useTranslation } from "react-i18next";
import type { RemotePermission } from "../../generated/commands";

/** 三档的展示顺序：从最小权限到最大，用户从上往下读就是逐步放开。 */
export const REMOTE_PERMISSIONS: RemotePermission[] = ["read-only", "workspace-write", "full"];

/** wire 值（带连字符，与 sidecar 档位同字面量）→ i18n key 片段。 */
export const REMOTE_PERMISSION_I18N: Record<RemotePermission, string> = {
  "read-only": "readOnly",
  "workspace-write": "workspaceWrite",
  full: "full",
};

/** 老配置没有这个字段（宿主侧同样默认最小档），读侧统一在这里兜住。 */
export function resolveRemotePermission(value: RemotePermission | undefined): RemotePermission {
  return value && REMOTE_PERMISSION_I18N[value] ? value : "read-only";
}

/** 该档位的显示名（卡片与复核页只需要名字，不需要整个选择器）。 */
export function useRemotePermissionLabel(): (value: RemotePermission | undefined) => string {
  const { t } = useTranslation("kb");
  return (value) =>
    t(`channel.permission.${REMOTE_PERMISSION_I18N[resolveRemotePermission(value)]}`);
}
