import { Eye } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { logger } from "../../../platform/log";
import { grantedThreadOf, useFocusTerminalStore } from "../focusTerminalStore";

/** 终端面板顶部：这个终端正交给专注对话的 agent 写入时提示一行，可当场收回。 */
export function FocusTerminalGrantBanner({ shellId }: { shellId: string | null }) {
  const { t } = useTranslation("chat");
  const granted = useFocusTerminalStore((s) =>
    shellId ? grantedThreadOf(s.byThread, shellId) !== null : false,
  );
  const revokeShell = useFocusTerminalStore((s) => s.revokeShell);
  if (!shellId || !granted) return null;
  return (
    <div className="flex items-center gap-2 border-b border-line bg-warning/10 px-3 py-1 text-caption text-warning">
      <Eye size={12} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("focus.terminal.banner")}</span>
      <button
        type="button"
        onClick={() =>
          void revokeShell(shellId).catch((error) =>
            logger.warn("focus terminal revoke failed:", error),
          )
        }
        className="shrink-0 rounded px-1.5 font-medium hover:bg-warning/20"
      >
        {t("focus.terminal.revoke")}
      </button>
    </div>
  );
}
