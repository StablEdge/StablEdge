import {
  CheckCircle2,
  ExternalLink,
  MonitorUp,
  MousePointerClick,
  ShieldAlert,
} from "../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { SystemPrivacyKind, SystemPrivacyState } from "../../platform/systemPrivacy";
import { SYSTEM_PRIVACY_TESTID } from "./constants";
import type { SystemPrivacyController } from "./useSystemPrivacy";
import { DISPLAY_NAME } from "../../platform/buildFlavor";

const ROWS: { kind: SystemPrivacyKind; icon: ReactNode }[] = [
  { kind: "accessibility", icon: <MousePointerClick size={18} /> },
  { kind: "screen_recording", icon: <MonitorUp size={18} /> },
];

function stateOf(controller: SystemPrivacyController, kind: SystemPrivacyKind): SystemPrivacyState {
  const status = controller.status;
  if (!status) return "unsupported";
  return kind === "accessibility" ? status.accessibility : status.screen_recording;
}

/**
 * 两项系统权限的状态与操作。未授权时：首次点「请求授权」弹系统框并把应用加入
 * 设置列表；请求过一次后改为「打开系统设置」，系统框不会再弹。
 */
export function SystemPrivacyPanel({ controller }: { controller: SystemPrivacyController }) {
  const { t } = useTranslation("settings");

  return (
    <div className="space-y-3" data-testid={SYSTEM_PRIVACY_TESTID.PANEL}>
      {ROWS.map(({ kind, icon }) => {
        const state = stateOf(controller, kind);
        const granted = state === "granted";
        const askedBefore = controller.requested.has(kind);
        return (
          <div
            key={kind}
            data-testid={SYSTEM_PRIVACY_TESTID.row(kind)}
            data-state={state}
            className="flex items-start gap-3 rounded-2xl border border-line bg-surface-active/40 px-4 py-3"
          >
            <div className="mt-0.5 text-fg-muted">{icon}</div>
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium text-fg">
                {t(`system.privacy.${kind}.title`)}
                <span className={granted ? "ml-2 text-success" : "ml-2 text-warning"}>
                  {granted ? (
                    <CheckCircle2 size={14} className="inline" />
                  ) : (
                    <ShieldAlert size={14} className="inline" />
                  )}{" "}
                  {t(granted ? "system.privacy.granted" : "system.privacy.notGranted")}
                </span>
              </p>
              <p className="mt-1 text-caption leading-relaxed text-fg-secondary">
                {t(`system.privacy.${kind}.desc`)}
              </p>
            </div>
            {granted ? null : (
              <button
                type="button"
                onClick={() =>
                  void (askedBefore ? controller.openSettings(kind) : controller.request(kind))
                }
                data-testid={SYSTEM_PRIVACY_TESTID.action(kind)}
                className="flex shrink-0 items-center gap-1.5 rounded-xl bg-brand-500 px-3 py-2 text-caption font-medium text-on-accent transition-colors hover:bg-brand-600"
              >
                {askedBefore ? <ExternalLink size={14} /> : null}
                {t(askedBefore ? "system.privacy.openSettings" : "system.privacy.request")}
              </button>
            )}
          </div>
        );
      })}
      <p className="text-caption leading-relaxed text-fg-muted">
        {t("system.privacy.restartHint", { brand: DISPLAY_NAME })}
      </p>
    </div>
  );
}
