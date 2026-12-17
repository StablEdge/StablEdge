import { useTranslation } from "react-i18next";
import { Pin, X } from "../../shared/ui/icons";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import {
  ARTIFACT_PANEL_ICON_BUTTON_CLASS,
  ARTIFACT_PANEL_ICON_SIZE,
  ARTIFACT_PANEL_PIN_ACTIVE_CLASS,
} from "./drawerConstants";

export interface ArtifactPanelWindowButtonsProps {
  /** 对话区够宽，放得下常驻窗口；不够宽时图钉置灰。 */
  canDock: boolean;
}

/** 窗口标题栏右侧的固定 / 关闭：产物列表与主对话的分段栏共用。 */
export function ArtifactPanelWindowButtons({ canDock }: ArtifactPanelWindowButtonsProps) {
  const { t } = useTranslation("artifacts");
  const closePanel = useArtifactOutputStore((state) => state.closePanel);
  const pinned = useArtifactOutputStore((state) => state.pinned);
  const togglePinned = useArtifactOutputStore((state) => state.togglePinned);
  const pinLabel = !canDock ? t("action.pinTooNarrow") : t(pinned ? "action.unpin" : "action.pin");
  return (
    <>
      <button
        type="button"
        onClick={togglePinned}
        disabled={!canDock}
        className={`${ARTIFACT_PANEL_ICON_BUTTON_CLASS} ${
          pinned && canDock ? ARTIFACT_PANEL_PIN_ACTIVE_CLASS : ""
        }`}
        aria-label={pinLabel}
        aria-pressed={pinned && canDock}
        title={pinLabel}
      >
        <Pin size={ARTIFACT_PANEL_ICON_SIZE} />
      </button>
      <button
        type="button"
        onClick={closePanel}
        className={ARTIFACT_PANEL_ICON_BUTTON_CLASS}
        aria-label={t("action.close")}
        title={t("action.close")}
      >
        <X size={ARTIFACT_PANEL_ICON_SIZE} />
      </button>
    </>
  );
}
