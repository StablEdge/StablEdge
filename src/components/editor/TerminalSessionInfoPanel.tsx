import { useEffect, useRef } from "react";
import { CircleAlert } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { TerminalSessionInfo } from "../../generated/commands";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import {
  formatProcessId,
  formatTerminalStartedAt,
  terminalOwnerLabel,
  terminalShellLabel,
  terminalStatusLabel,
} from "./terminalDisplay";

function InfoRow({
  label,
  value,
  unknownLabel,
}: {
  label: string;
  value: string;
  unknownLabel: string;
}) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      <span className="shrink-0 text-on-scrim/50">{label}</span>
      <span className="min-w-0 break-all text-on-scrim/85">{value || unknownLabel}</span>
    </div>
  );
}

const INFO_BUTTON_CLASS =
  "flex h-8 w-8 items-center justify-center rounded-full border border-on-scrim/10 bg-scrim-solid/40 text-on-scrim/70 backdrop-blur-sm transition-[opacity,color,background-color] hover:bg-scrim hover:text-on-scrim";
/**
 * 平时半透明：看得见、不抢右上角的字；悬停或键盘聚焦时全显（P-046，用户 12-16 18:3x 选 b，
 * 改掉 U-07 的全透明——全透明让人以为按钮没了）。归属另由终端标签上的图标表示。
 */
const INFO_BUTTON_IDLE_CLASS = "opacity-40 hover:opacity-100 focus-visible:opacity-100";
const INFO_BUTTON_OPEN_CLASS = "opacity-100";

/** 终端页右上角悬浮按钮：点击展示 session 元信息（类似 VS Code terminal hover）。 */
export function TerminalSessionInfoPanel({
  session,
  open,
  onToggle,
  onClose,
}: {
  session: TerminalSessionInfo | null;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  useOverlayBrowserAvoidance(open && Boolean(session));
  const { t } = useTranslation("editor");
  const panelRef = useRef<HTMLDivElement>(null);
  const panelTitle = t("terminal.panelTitle");
  const unknownLabel = t("terminal.unknown");

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, onClose]);

  return (
    <div ref={panelRef} className="absolute right-3 top-3 z-20">
      <button
        type="button"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={onToggle}
        title={panelTitle}
        aria-label={panelTitle}
        aria-expanded={open}
        className={`${INFO_BUTTON_CLASS} ${open ? INFO_BUTTON_OPEN_CLASS : INFO_BUTTON_IDLE_CLASS}`}
      >
        <CircleAlert size={16} />
      </button>
      {open && session && (
        <div className="absolute right-0 top-10 w-72 rounded-lg border border-on-scrim/10 bg-scrim-solid/95 p-3 shadow-xl backdrop-blur-md">
          <p className="mb-2 text-xs font-semibold text-on-scrim">{panelTitle}</p>
          <div className="flex flex-col gap-1.5">
            <InfoRow
              label={t("terminal.processId")}
              value={formatProcessId(session.process_id)}
              unknownLabel={unknownLabel}
            />
            <InfoRow
              label={t("terminal.shell")}
              value={terminalShellLabel(session)}
              unknownLabel={unknownLabel}
            />
            <InfoRow
              label={t("terminal.status")}
              value={terminalStatusLabel(session.status)}
              unknownLabel={unknownLabel}
            />
            <InfoRow
              label={t("terminal.started")}
              value={formatTerminalStartedAt(session.created_at_ms)}
              unknownLabel={unknownLabel}
            />
            <InfoRow
              label={t("terminal.owner")}
              value={terminalOwnerLabel(session.owner)}
              unknownLabel={unknownLabel}
            />
            <InfoRow label={t("terminal.cwd")} value={session.cwd} unknownLabel={unknownLabel} />
            {session.command ? (
              <InfoRow
                label={t("terminal.command")}
                value={session.command}
                unknownLabel={unknownLabel}
              />
            ) : null}
            {session.exit_code != null ? (
              <InfoRow
                label={t("terminal.exitCode")}
                value={String(session.exit_code)}
                unknownLabel={unknownLabel}
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
