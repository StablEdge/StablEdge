import { SplitSquareHorizontal, SplitSquareVertical, X } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { EDITOR_TAB_BAR_ICON_BUTTON_CLASS as BTN_CLASS } from "../../shared/ui/workspacePaneStyles";
import { PaneHideButton } from "../../features/chat-workspace/PaneHideButton";

/**
 * 分屏 pane 标签栏右侧的布局控制：向右 / 向下拆分、关闭当前分屏。
 *
 * 已达分屏上限时禁用拆分按钮并提示。有多个 pane 时 X 只关当前分屏；仅剩一个
 * pane 时 X 收起整个编辑器板块（与布局下拉的开关联动）。
 */
export function EditorPaneSplitControls({
  canSplit,
  canClose,
  onSplitRight,
  onSplitDown,
  onClose,
}: {
  canSplit: boolean;
  canClose: boolean;
  onSplitRight: () => void;
  onSplitDown: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");

  return (
    <div className="flex items-center">
      <button
        type="button"
        onClick={onSplitRight}
        disabled={!canSplit}
        className={BTN_CLASS}
        title={canSplit ? t("split.right") : t("split.maxPanes")}
        aria-label={t("split.right")}
      >
        <SplitSquareHorizontal size={15} />
      </button>
      <button
        type="button"
        onClick={onSplitDown}
        disabled={!canSplit}
        className={BTN_CLASS}
        title={canSplit ? t("split.down") : t("split.maxPanes")}
        aria-label={t("split.down")}
      >
        <SplitSquareVertical size={15} />
      </button>
      {canClose ? (
        <button
          type="button"
          onClick={onClose}
          className={BTN_CLASS}
          title={t("split.closePane")}
          aria-label={t("split.closePane")}
        >
          <X size={15} />
        </button>
      ) : (
        <PaneHideButton pane="editor" className={BTN_CLASS} iconSize={15} />
      )}
    </div>
  );
}
