/**
 * 安装审阅框（`PluginInstallPreview`）的权限分组、可选权限勾选与「启动方式」状态。
 * 单独成 hook 是为了让审阅框组件只管渲染；清单派生的纯函数仍在 `pluginInstallPreviewModel.ts`
 * 与 `pluginInstallLaunchModel.ts`。
 */
import { useEffect, useMemo, useState } from "react";
import { isWorkspaceScopedPermission } from "../../entities/knowledge-plugin/constants";
import { pluginPermissionCodes } from "../../entities/knowledge-plugin/permissionLabels";
import type { PluginManifest } from "../../generated/commands";
import type { PluginInstallGrantSelection } from "../../platform/commands";
import {
  defaultInstallLaunchMode,
  manifestMainWindows,
  type PluginInstallLaunchMode,
} from "./pluginInstallLaunchModel";
import {
  initialOptionalGrantKeys,
  installGrantKey,
  isHiddenInstallPermission,
  normalizedGrantWorker,
} from "./pluginInstallPreviewModel";

const EMPTY_REQUESTED_PERMISSIONS: NonNullable<PluginManifest["requested_permissions"]> = [];

export function usePluginInstallReview(
  manifest: PluginManifest,
  initialSelectedOptionalPermissions: PluginInstallGrantSelection[],
  currentLaunchMode: PluginInstallLaunchMode | null,
  declinedOptionalPermissions: readonly string[],
) {
  const requestedPermissions = manifest.requested_permissions ?? EMPTY_REQUESTED_PERMISSIONS;
  const requiredPermissions = requestedPermissions.filter(
    (request) => !request.optional && !isHiddenInstallPermission(request.permission),
  );
  const selectableOptionalPermissions = useMemo(
    () =>
      requestedPermissions.filter(
        (request) =>
          request.optional &&
          !isHiddenInstallPermission(request.permission) &&
          (request.worker === "host" || isWorkspaceScopedPermission(request.permission)),
      ),
    [requestedPermissions],
  );
  const mainWindows = useMemo(() => manifestMainWindows(manifest), [manifest]);
  const initialLaunchMode = defaultInstallLaunchMode(mainWindows, currentLaunchMode);
  const [launchMode, setLaunchMode] = useState(initialLaunchMode);
  useEffect(() => {
    setLaunchMode(initialLaunchMode);
  }, [initialLaunchMode, manifest.plugin_id, manifest.version]);
  const confirmedLaunchMode = mainWindows.length > 0 ? launchMode : null;
  const deferredWorkerPermissions = requestedPermissions.filter(
    (request) =>
      request.optional &&
      request.worker !== "host" &&
      !isWorkspaceScopedPermission(request.permission),
  );
  const [selectedOptional, setSelectedOptional] = useState<Set<string>>(() =>
    initialOptionalGrantKeys(
      selectableOptionalPermissions,
      initialSelectedOptionalPermissions,
      declinedOptionalPermissions,
    ),
  );
  useEffect(() => {
    setSelectedOptional(
      initialOptionalGrantKeys(
        selectableOptionalPermissions,
        initialSelectedOptionalPermissions,
        declinedOptionalPermissions,
      ),
    );
  }, [
    declinedOptionalPermissions,
    initialSelectedOptionalPermissions,
    manifest.plugin_id,
    manifest.version,
    selectableOptionalPermissions,
  ]);
  const selection = useMemo(
    () =>
      selectableOptionalPermissions
        .filter((request) =>
          selectedOptional.has(installGrantKey(request.permission, request.worker)),
        )
        .map((request) => ({
          permission: request.permission,
          ...(normalizedGrantWorker(request.permission, request.worker) ? { worker: "host" } : {}),
        })),
    [selectableOptionalPermissions, selectedOptional],
  );
  const legacyRequiredPermissions = pluginPermissionCodes(manifest).filter(
    (code) =>
      !isHiddenInstallPermission(code) &&
      !requestedPermissions.some((request) => request.permission === code),
  );

  return {
    requiredPermissions,
    selectableOptionalPermissions,
    deferredWorkerPermissions,
    legacyRequiredPermissions,
    selectedOptional,
    setSelectedOptional,
    selection,
    confirmedLaunchMode,
    setLaunchMode,
  };
}
