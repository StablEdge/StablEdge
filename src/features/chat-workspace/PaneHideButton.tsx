import { ICON_SLOT, SlotIcon } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { WORKSPACE_HEADER_ICON_BUTTON_CLASS } from "../../shared/ui/workspacePaneStyles";
import {
  hideChatPane,
  useChatPaneHiddenFlags,
  visibleChatPaneCount,
  type HideableChatPane,
} from "./chatPaneVisibility";
import { useChatPaneLabels } from "./useChatPaneLabels";

const DEFAULT_ICON_SIZE = 14;

export interface PaneHideButtonProps {
  pane: HideableChatPane;
  /** 跟随所在标题栏的按钮样式；缺省为工作区标题头按钮。 */
  className?: string;
  iconSize?: number;
}

/**
 * 板块标题栏右端的关闭钮：收起整个板块，等同于在布局下拉里关掉它的开关。
 * 它是最后一个可见板块时不渲染——布局下拉同样不允许关掉最后一栏。
 */
export function PaneHideButton({
  pane,
  className = WORKSPACE_HEADER_ICON_BUTTON_CLASS,
  iconSize = DEFAULT_ICON_SIZE,
}: PaneHideButtonProps) {
  const { t } = useTranslation("workspace");
  const labels = useChatPaneLabels();
  const hidden = useChatPaneHiddenFlags();
  if (hidden[pane] || visibleChatPaneCount(hidden) <= 1) return null;
  const label = t("layoutEditor.hidePane", { label: labels[pane] });
  return (
    <button
      type="button"
      onClick={() => hideChatPane(pane)}
      className={className}
      title={label}
      aria-label={label}
      data-testid={`pane-hide-${pane}`}
    >
      <SlotIcon slot={ICON_SLOT.PANE_HIDE} size={iconSize} />
    </button>
  );
}
