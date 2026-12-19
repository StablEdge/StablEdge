import type { TFunction } from "i18next";

import type { SystemPrivacyKind } from "../../platform/systemPrivacy";
import type { MacPermissionsController } from "./useMacPermissions";

export interface RowAction {
  label: string;
  external: boolean;
  run: () => Promise<void>;
}

/**
 * 首次点「请求授权」弹系统框；请求过一次（或系统框不会再弹）后改为打开系统设置。
 * `unknown` / `unavailable`（App 没在运行、浏览器没开）始终给「请求授权」：开了再点即可。
 */
export function privacyAction(
  controller: MacPermissionsController,
  t: TFunction<"settings">,
  kind: SystemPrivacyKind,
  promptable: boolean,
): RowAction | null {
  const state = controller.privacy?.[kind] ?? "unknown";
  if (state === "granted" || state === "unsupported") return null;
  const retry = state === "unknown" || state === "unavailable";
  if (promptable && (retry || !controller.requested.has(kind))) {
    return {
      label: t("macPermissions.action.request"),
      external: false,
      run: () => controller.request(kind),
    };
  }
  return {
    label: t("macPermissions.action.openSettings"),
    external: true,
    run: () => controller.openSettings(kind),
  };
}
