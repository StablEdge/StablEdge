import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pin } from "../../../shared/ui/icons";

/** 标签上前置标志的图钉尺寸。 */
export const PINNED_TAB_ICON_SIZE = 11;

/** 前置标签的图钉标志：常显（不随 hover 隐藏），排在标签图标前。 */
export function PinnedTabMark({ children }: { children?: ReactNode }) {
  const { t } = useTranslation("chat");
  const label = t("tabMenu.pinned");
  return (
    <>
      <Pin
        size={PINNED_TAB_ICON_SIZE}
        role="img"
        aria-label={label}
        data-testid="conversation-tab-pinned"
        className="shrink-0 text-fg-muted"
      >
        <title>{label}</title>
      </Pin>
      {children}
    </>
  );
}
