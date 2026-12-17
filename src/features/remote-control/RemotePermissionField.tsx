import { useTranslation } from "react-i18next";
import { ShieldAlert } from "../../shared/ui/icons";
import type { RemotePermission } from "../../generated/commands";
import { SettingsDropdown } from "../settings/ui/SettingsRows";
import { FieldHint } from "./FieldHint";
import {
  REMOTE_PERMISSIONS,
  REMOTE_PERMISSION_I18N,
  resolveRemotePermission,
} from "./remotePermission";

/**
 * 权限档选择器（接入向导与账号详情共用）。
 *
 * 每一档下面都跟着一句"能做什么、不能做什么"：档名本身（只读 / 完全操作）看不出边界，
 * 而选错的后果是远端要么什么都做不了、要么什么都能做。`hintAsIcon` 把这句收进标题旁的
 * 图标；完全操作档的警示始终外露。
 */
export function RemotePermissionField({
  value,
  disabled = false,
  hintAsIcon = false,
  onChange,
}: {
  value: RemotePermission | undefined;
  disabled?: boolean;
  hintAsIcon?: boolean;
  onChange: (value: RemotePermission) => void;
}) {
  const { t } = useTranslation("kb");
  const current = resolveRemotePermission(value);
  const label = t("channel.permission.label");
  const hint = t(`channel.permission.${REMOTE_PERMISSION_I18N[current]}Hint`);
  const select = (
    <SettingsDropdown
      value={current}
      disabled={disabled}
      ariaLabel={hintAsIcon ? label : undefined}
      onChange={onChange}
      options={REMOTE_PERMISSIONS.map((permission) => ({
        value: permission,
        label: t(`channel.permission.${REMOTE_PERMISSION_I18N[permission]}`),
      }))}
    />
  );
  return (
    <div className="space-y-1.5">
      {hintAsIcon ? (
        <>
          <div className="flex items-center gap-1.5">
            <h4 className="text-caption font-medium text-fg-secondary">{label}</h4>
            <FieldHint text={hint} />
          </div>
          {select}
        </>
      ) : (
        <>
          <label className="block space-y-1.5">
            <span className="text-caption text-fg-secondary">{label}</span>
            {select}
          </label>
          <p className="text-caption text-fg-subtle">{hint}</p>
        </>
      )}
      {current === "full" && (
        <p className="flex items-start gap-1.5 text-caption text-danger">
          <ShieldAlert size={13} className="mt-0.5 shrink-0" />
          {t("channel.permission.hint")}
        </p>
      )}
    </div>
  );
}
