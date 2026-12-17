/** 对话行上的「在另一窗口打开」标记：只在对话被别的窗口打开时出现（接口-B §4）。 */
import type { TFunction } from "i18next";
import { AppWindow } from "../../../shared/ui/icons";

const MARK_ICON_SIZE = 12;

export function ThreadOtherWindowMark({
  ownerWindow,
  t,
}: {
  ownerWindow: string | null;
  t: TFunction<"workspace">;
}) {
  if (!ownerWindow) return null;
  const label = t("thread.openInOtherWindow");
  return (
    <AppWindow
      size={MARK_ICON_SIZE}
      role="img"
      aria-label={label}
      data-testid="sidebar-thread-other-window"
      className="shrink-0 text-fg-subtle"
    >
      <title>{label}</title>
    </AppWindow>
  );
}
