import {
  ARTIFACT_ENTRY_BUTTON_CLASS,
  ARTIFACT_ENTRY_ICON_SIZE,
  ARTIFACT_ENTRY_TIP_CLASS,
} from "../../agent-outputs/drawerConstants";
import { usePaneVisibilityItems } from "../../chat-workspace/usePaneVisibilityItems";
import { CHAT_PANE_ID_EDITOR } from "../../chat-workspace/constants";
import { useWorkspaceLayoutStore } from "../../../stores/workspaceLayoutStore";
import { EditorPaneIcon } from "./EditorPaneIcon";
import { editorPaneSide, toggleEditorFromChat } from "./editorToggle";
import {
  CHAT_VIEW_TOOLBAR_CLASS,
  CHAT_VIEW_TOOLBAR_RIGHT_PX,
  CHAT_VIEW_TOOLBAR_TOP_PX,
} from "./constants";

export interface ChatViewToolbarProps {
  /** 产物大窗口展开时和产物入口一起让位隐藏。 */
  hidden: boolean;
  /** 右边距：由抽屉按一级入口栏的宽度（产物，或待确定 + 产物）算出，缺省只让开产物入口。 */
  right?: number;
}

/**
 * 对话视图右上角、产物入口左侧的编辑器开关：编辑器栏隐藏时显示并聚焦，显示时隐藏。
 * 显隐状态、文案和规则都取自顶部栏布局下拉里的编辑器开关（`usePaneVisibilityItems`），
 * 两处是同一个开关。由 ArtifactDrawer 渲染在它的根节点里，随产物入口一起定位。
 */
export function ChatViewToolbar({
  hidden,
  right = CHAT_VIEW_TOOLBAR_RIGHT_PX,
}: ChatViewToolbarProps) {
  const editorItem = usePaneVisibilityItems().find((item) => item.id === CHAT_PANE_ID_EDITOR);
  const side = useWorkspaceLayoutStore((s) => editorPaneSide(s.root));
  if (hidden || !editorItem) return null;
  return (
    <div
      className={CHAT_VIEW_TOOLBAR_CLASS}
      style={{ top: CHAT_VIEW_TOOLBAR_TOP_PX, right }}
      data-testid="chat-view-toolbar"
    >
      <button
        type="button"
        className={`relative ${ARTIFACT_ENTRY_BUTTON_CLASS}`}
        aria-label={editorItem.actionLabel}
        aria-pressed={editorItem.visible}
        onClick={toggleEditorFromChat}
      >
        <EditorPaneIcon size={ARTIFACT_ENTRY_ICON_SIZE} side={side} />
        <span className={ARTIFACT_ENTRY_TIP_CLASS} aria-hidden="true">
          {editorItem.actionLabel}
        </span>
      </button>
    </div>
  );
}
