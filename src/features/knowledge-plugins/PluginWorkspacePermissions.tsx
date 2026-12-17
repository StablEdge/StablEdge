import { Loader2 } from "../../shared/ui/icons";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART } from "../../entities/knowledge-plugin/constants";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { formatPluginPermissionLabel } from "../../entities/knowledge-plugin/permissionLabels";
import { Switch } from "../../shared/ui/Switch";
import { DetailCard, DetailNote, DetailRow, DetailSection } from "./pluginDetailUi";
import { pluginPermissionHint, requiredPluginPermissions } from "./pluginDetailModel";
import {
  listPluginHostPermissions,
  listPluginWorkspacePermissions,
  setPluginHostPermission,
  setPluginWorkspacePermission,
} from "./api";
import { permissionFailureContext } from "./pluginPanelShared";
import type {
  PluginHostPermissionGrant,
  PluginWorkspacePermissionGrant,
} from "../../generated/commands";
import { logger } from "../../platform/log";

/**
 * 插件详情「权限」：一个列表，每行权限名加一句说明。必需权限只列出，可选权限在行尾给开关
 * （Workspace 作用域走 `plugin_workspace_permission_set`，Host 作用域走 `plugin_host_permission_set`）。
 * 没有任何权限时整节不显示。
 */
export function PluginWorkspacePermissions({
  plugin,
  disabled,
  onChanged,
}: {
  plugin: KnowledgePlugin;
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation("kb");
  // 随启动打开改由「启动方式」（常驻名单）决定，取代了 `ui.window.autostart`（用户 11-14）；
  // 不列出这一项，以免留下一个勾了也不起作用的勾选框。
  const workspacePermissions = (plugin.optionalWorkspacePermissions ?? []).filter(
    (permission) => permission !== PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART,
  );
  const [grants, setGrants] = useState<Record<string, PluginWorkspacePermissionGrant[]>>({});
  const [hostGrants, setHostGrants] = useState<PluginHostPermissionGrant[]>([]);
  const required = requiredPluginPermissions(plugin);
  const hasOptional = workspacePermissions.length > 0 || plugin.optionalHostPermissions.length > 0;
  const [loading, setLoading] = useState(hasOptional);
  const [changing, setChanging] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!hasOptional) return;
    let alive = true;
    setLoading(true);
    setFailed(false);
    void Promise.all([
      listPluginHostPermissions(plugin.pluginId),
      Promise.all(
        (plugin.workspaceIds ?? []).map(
          async (workspaceId) =>
            [
              workspaceId,
              await listPluginWorkspacePermissions(plugin.pluginId, workspaceId),
            ] as const,
        ),
      ),
    ])
      .then(([nextHostGrants, entries]) => {
        if (alive) {
          setHostGrants(nextHostGrants);
          setGrants(Object.fromEntries(entries));
        }
      })
      .catch((reason) => {
        logger.error("[knowledge-plugins] permission load failed", {
          pluginId: plugin.pluginId,
          workspaceIds: plugin.workspaceIds,
          ...permissionFailureContext(reason),
        });
        if (alive) setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [hasOptional, plugin.pluginId, plugin.version, plugin.workspaceIds]);

  const setPermission = async (workspaceId: string, permission: string, granted: boolean) => {
    const key = `${workspaceId}:${permission}`;
    setChanging(key);
    setFailed(false);
    try {
      const next = await setPluginWorkspacePermission(
        plugin.pluginId,
        workspaceId,
        permission,
        granted,
      );
      setGrants((current) => ({ ...current, [workspaceId]: next }));
      await onChanged();
    } catch (reason) {
      logger.error("[knowledge-plugins] workspace permission update failed", {
        pluginId: plugin.pluginId,
        workspaceId,
        permission,
        granted,
        ...permissionFailureContext(reason),
      });
      setFailed(true);
    } finally {
      setChanging(null);
    }
  };

  const setHostPermission = async (permission: string, granted: boolean) => {
    const key = `host:${permission}`;
    setChanging(key);
    setFailed(false);
    try {
      setHostGrants(await setPluginHostPermission(plugin.pluginId, permission, granted));
      await onChanged();
    } catch (reason) {
      logger.error("[knowledge-plugins] host permission update failed", {
        pluginId: plugin.pluginId,
        permission,
        granted,
        ...permissionFailureContext(reason),
      });
      setFailed(true);
    } finally {
      setChanging(null);
    }
  };

  if (required.length === 0 && !hasOptional) return null;

  const locked = disabled || loading || changing !== null;
  const multipleWorkspaces = plugin.workspaceIds.length > 1;
  const titleOf = (permission: string, optional: boolean, workspaceId?: string) => {
    const label = formatPluginPermissionLabel(permission, t);
    return (
      <span className="flex flex-wrap items-center gap-x-2">
        <span>
          {multipleWorkspaces && workspaceId
            ? t("plugins.detail.permission.inWorkspace", { label, workspace: workspaceId })
            : label}
        </span>
        {optional && (
          <span className="text-micro text-fg-subtle">
            {t("plugins.detail.permission.optional")}
          </span>
        )}
      </span>
    );
  };
  const trailing = (
    key: string,
    checked: boolean,
    label: string,
    onChange: (next: boolean) => void,
  ) => (
    <>
      {changing === key && <Loader2 size={14} className="animate-spin text-fg-muted" />}
      <Switch size="sm" checked={checked} disabled={locked} ariaLabel={label} onChange={onChange} />
    </>
  );

  return (
    <DetailSection title={t("plugins.detail.section.permissions")} testId="plugin-permissions">
      <DetailCard>
        {required.map((permission) => (
          <DetailRow
            key={`required:${permission}`}
            title={titleOf(permission, false)}
            hint={pluginPermissionHint(permission, t)}
          />
        ))}
        {plugin.optionalHostPermissions.map((permission) => {
          const key = `host:${permission}`;
          const label = formatPluginPermissionLabel(permission, t);
          const checked =
            hostGrants.find((item) => item.permission === permission)?.granted ?? false;
          return (
            <DetailRow
              key={key}
              title={titleOf(permission, true)}
              hint={pluginPermissionHint(permission, t)}
              trailing={trailing(
                key,
                checked,
                label,
                (next) => void setHostPermission(permission, next),
              )}
            />
          );
        })}
        {plugin.workspaceIds.flatMap((workspaceId) =>
          workspacePermissions.map((permission) => {
            const key = `${workspaceId}:${permission}`;
            const label = formatPluginPermissionLabel(permission, t);
            const checked =
              (grants[workspaceId] ?? []).find((item) => item.permission === permission)?.granted ??
              false;
            return (
              <DetailRow
                key={key}
                title={titleOf(permission, true, workspaceId)}
                hint={pluginPermissionHint(permission, t)}
                trailing={trailing(
                  key,
                  checked,
                  label,
                  (next) => void setPermission(workspaceId, permission, next),
                )}
              />
            );
          }),
        )}
        {failed && <DetailNote tone="danger">{t("plugins.permissions.error")}</DetailNote>}
      </DetailCard>
    </DetailSection>
  );
}
