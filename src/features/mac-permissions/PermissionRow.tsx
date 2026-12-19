import {
  CheckCircle2,
  CircleHelp,
  ExternalLink,
  Loader2,
  ShieldAlert,
} from "../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { SystemPrivacyState } from "../../platform/systemPrivacy";
import { MAC_PERMISSIONS_TESTID } from "./constants";
import type { RowAction } from "./rowAction";

/** 行状态：与系统隐私状态同形，通知授权映射进来。 */
export type RowState = SystemPrivacyState;

export interface RowModel {
  id: string;
  icon: ReactNode;
  state: RowState;
  /** 可选项（完全磁盘访问 / App 自动化）：未授权显示「推荐」而不是警告。 */
  optional?: boolean;
  /** `unavailable` 状态的文案键（缺省为「需先打开浏览器」）。 */
  unavailableKey?: string;
  /** `unknown` 状态的文案键（缺省为「未确认」）。 */
  unknownKey?: string;
  action: RowAction | null;
}

function StateBadge({ row }: { row: RowModel }) {
  const { t } = useTranslation("settings");
  const { state, optional } = row;
  if (state === "granted") {
    return (
      <span className="ml-2 text-success">
        <CheckCircle2 size={14} className="inline" /> {t("macPermissions.state.granted")}
      </span>
    );
  }
  if (state === "unknown" || state === "unavailable") {
    const key =
      state === "unknown"
        ? (row.unknownKey ?? "macPermissions.state.unknown")
        : (row.unavailableKey ?? "macPermissions.state.unavailable");
    return (
      <span className="ml-2 text-fg-muted">
        <CircleHelp size={14} className="inline" /> {t(key)}
      </span>
    );
  }
  return (
    <span className={optional ? "ml-2 text-fg-muted" : "ml-2 text-warning"}>
      <ShieldAlert size={14} className="inline" />{" "}
      {t(optional ? "macPermissions.state.recommended" : "macPermissions.state.notGranted")}
    </span>
  );
}

export function PermissionRow({
  row,
  busy,
  spinning,
}: {
  row: RowModel;
  busy: boolean;
  spinning: boolean;
}) {
  const { t } = useTranslation("settings");
  return (
    <div
      data-testid={MAC_PERMISSIONS_TESTID.row(row.id)}
      data-state={row.state}
      className="flex items-start gap-3 rounded-2xl border border-line bg-surface-active/40 px-4 py-3"
    >
      <div className="mt-0.5 text-fg-muted">{row.icon}</div>
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium text-fg">
          {t(`macPermissions.row.${row.id}.title`)}
          <StateBadge row={row} />
        </p>
        <p className="mt-1 text-caption leading-relaxed text-fg-secondary">
          {t(`macPermissions.row.${row.id}.desc`)}
        </p>
      </div>
      {row.action ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void row.action?.run()}
          data-testid={MAC_PERMISSIONS_TESTID.action(row.id)}
          className="flex shrink-0 items-center gap-1.5 rounded-xl bg-surface-active px-3 py-2 text-caption font-medium text-fg transition-colors hover:bg-surface-hover disabled:opacity-60"
        >
          {spinning ? <Loader2 size={14} className="animate-spin" /> : null}
          {row.action.external ? <ExternalLink size={14} /> : null}
          {row.action.label}
        </button>
      ) : null}
    </div>
  );
}
