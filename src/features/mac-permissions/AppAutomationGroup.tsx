import {
  BookUser,
  CalendarDays,
  Folder,
  Image,
  ListChecks,
  Loader2,
  Mail,
  StickyNote,
} from "../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { APP_AUTOMATION_KINDS } from "../../platform/systemPrivacy";
import { MAC_PERMISSIONS_TESTID } from "./constants";
import { PermissionRow, type RowModel } from "./PermissionRow";
import { privacyAction } from "./rowAction";
import type { MacPermissionsController } from "./useMacPermissions";

const ICONS: Record<(typeof APP_AUTOMATION_KINDS)[number], ReactNode> = {
  photos: <Image size={18} />,
  calendar: <CalendarDays size={18} />,
  reminders: <ListChecks size={18} />,
  contacts: <BookUser size={18} />,
  notes: <StickyNote size={18} />,
  mail: <Mail size={18} />,
  finder: <Folder size={18} />,
};

/**
 * 可选分组「让 Agent 操作这些 App」：照片 / 日历 / 提醒事项 / 通讯录 / 备忘录 / 邮件 / 访达的自动化授权。
 * 不随「一键授权」申请、也不触发自动弹窗；App 没开时宿主会在后台隐藏启动它再弹框（mac 分支，清单 §36）。
 */
export function AppAutomationGroup({ controller }: { controller: MacPermissionsController }) {
  const { t } = useTranslation("settings");
  const busyGroup = controller.busy === "apps" || controller.busy === "all";
  const rows: RowModel[] = APP_AUTOMATION_KINDS.map((kind) => ({
    id: kind,
    icon: ICONS[kind],
    state: controller.privacy?.[kind] ?? "unknown",
    optional: true,
    unknownKey: "macPermissions.state.appNotRunning",
    action: privacyAction(controller, t, kind, true),
  }));
  const pending = rows.some((row) => row.state !== "granted" && row.state !== "unsupported");

  return (
    <div className="space-y-3 pt-2">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-fg">{t("macPermissions.apps.title")}</p>
          <p className="mt-1 text-caption leading-relaxed text-fg-secondary">
            {t("macPermissions.apps.desc")}
          </p>
        </div>
        {pending ? (
          <button
            type="button"
            disabled={busyGroup || controller.busy !== null}
            onClick={() => void controller.requestApps()}
            data-testid={MAC_PERMISSIONS_TESTID.GRANT_APPS}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-surface-active px-3 py-2 text-caption font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-60"
          >
            {controller.busy === "apps" ? <Loader2 size={14} className="animate-spin" /> : null}
            {t(
              controller.busy === "apps"
                ? "macPermissions.apps.granting"
                : "macPermissions.apps.grantAll",
            )}
          </button>
        ) : null}
      </div>
      {rows.map((row) => (
        <PermissionRow
          key={row.id}
          row={row}
          busy={busyGroup || controller.busy === row.id}
          spinning={controller.busy === row.id}
        />
      ))}
    </div>
  );
}
