import { RadioTower } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { remoteTitle } from "../focusRemote";
import { useFocusRemoteStore } from "../focusRemoteStore";

/** 专注中的远程投送标签：「钉钉 · 运维值班群」，往手机发失败时变成警告色并带原因。 */
export function FocusRemoteChip({ threadKey }: { threadKey: string }) {
  const { t } = useTranslation("chat");
  const session = useFocusRemoteStore((s) => s.byThread[threadKey] ?? null);
  if (!session) return null;
  const title = remoteTitle(session.config, t);
  const failed = session.sendError !== null;
  return (
    <span
      title={
        failed
          ? t("focus.remote.sendFailed", { error: session.sendError })
          : t("focus.remote.chipHint", { title })
      }
      className={`flex max-w-48 shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-caption ${
        failed ? "bg-danger/10 text-danger" : "bg-brand-500/10 text-brand-600"
      }`}
    >
      <RadioTower size={10} className="shrink-0" />
      <span className="truncate">{title}</span>
    </span>
  );
}
