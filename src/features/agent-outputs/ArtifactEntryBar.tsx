import type { ArtifactPanelSection } from "../../stores/artifactOutputStore";
import { ArtifactEntry } from "./ArtifactEntry";
import {
  ARTIFACT_ENTRY_BAR_CLASS,
  ARTIFACT_ENTRY_LAYOUT,
  artifactEntryBarPosition,
  artifactEntryBarVisible,
} from "./drawerConstants";
import { QuestionEntry } from "./QuestionEntry";

export interface ArtifactEntryBarProps {
  /** 当前对话有待确定表时为它的 id：多一个「待确定」入口。 */
  masterId: string | null;
  /** 设置里关掉「在右侧产物栏显示」时为 false：去掉产物入口（连同角标），待确定照旧。 */
  showArtifacts?: boolean;
  panelOpen: boolean;
  /** 窗口里正显示的面板（窗口收起时无意义）。 */
  section: ArtifactPanelSection;
  unread: boolean;
  /** 没看过的产物数：蓝点亮着时变多就轻跳。 */
  unseenCount: number;
  attentionTick: number;
  controlsId: string;
  onToggle: (section: ArtifactPanelSection) => void;
}

/**
 * 对话区右上角的一级入口栏：[待确定][产物]，编辑器开关贴在它左侧。
 * 各开各的面板：点当前已打开的那个收起窗口，点另一个直接切过去。
 * 展开后的摆法见 `ARTIFACT_ENTRY_LAYOUT`：默认常驻原位，窗口让到它下方。
 */
export function ArtifactEntryBar({
  masterId,
  showArtifacts = true,
  panelOpen,
  section,
  unread,
  unseenCount,
  attentionTick,
  controlsId,
  onToggle,
}: ArtifactEntryBarProps) {
  const layout = ARTIFACT_ENTRY_LAYOUT;
  const hidden = !artifactEntryBarVisible(panelOpen, layout);
  const { top, right } = artifactEntryBarPosition(panelOpen, layout);
  return (
    <div
      className={`${ARTIFACT_ENTRY_BAR_CLASS} ${hidden ? "pointer-events-none" : ""}`}
      data-hidden={hidden ? "" : undefined}
      data-layout={layout}
      style={{ top, right }}
      data-testid="artifact-entry-bar"
      data-window-control="true"
    >
      {masterId ? (
        <QuestionEntry
          masterId={masterId}
          hidden={hidden}
          pressed={panelOpen && section === "questions"}
          controlsId={controlsId}
          onToggle={() => onToggle("questions")}
        />
      ) : null}
      {showArtifacts ? (
        <ArtifactEntry
          hidden={hidden}
          pressed={panelOpen && section === "artifacts"}
          unread={unread}
          unseenCount={unseenCount}
          attentionTick={attentionTick}
          controlsId={controlsId}
          onToggle={() => onToggle("artifacts")}
        />
      ) : null}
    </div>
  );
}
