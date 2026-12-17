/** 对话视图右上角编辑器开关的尺寸与样式；外观沿用产物入口那一套。 */
import {
  ARTIFACT_ENTRY_OFFSET_PX,
  ARTIFACT_ENTRY_SIBLING_GAP_PX,
  ARTIFACT_ENTRY_SIZE_PX,
} from "../../agent-outputs/drawerConstants";

/** 开关贴在产物入口左侧：右边距 = 入口右边距 + 入口宽 + 间距。 */
export const CHAT_VIEW_TOOLBAR_RIGHT_PX =
  ARTIFACT_ENTRY_OFFSET_PX + ARTIFACT_ENTRY_SIZE_PX + ARTIFACT_ENTRY_SIBLING_GAP_PX;
export const CHAT_VIEW_TOOLBAR_TOP_PX = ARTIFACT_ENTRY_OFFSET_PX;
export const CHAT_VIEW_TOOLBAR_CLASS = "absolute z-20 flex items-center gap-1";

/** 编辑器相对对话区所在的一侧；图标里实心的那半边就画在这一侧。 */
export const EDITOR_SIDE_LEFT = "left";
export const EDITOR_SIDE_RIGHT = "right";
export type EditorSide = typeof EDITOR_SIDE_LEFT | typeof EDITOR_SIDE_RIGHT;

/**
 * 编辑器开关图标的几何（24 网格，与 lucide 的 PanelLeftClose 同一外形）：圆角矩形外框 +
 * 一条竖分隔线，分隔出的窄侧实心填充；不画箭头。
 */
export const EDITOR_TOGGLE_ICON_VIEWBOX = 24;
export const EDITOR_TOGGLE_ICON_FRAME = { x: 3, y: 3, size: 18, radius: 2 } as const;
/** 分隔线到外框左边的距离：左侧实心时线在 x=9，右侧实心时镜像到 x=15。 */
export const EDITOR_TOGGLE_ICON_DIVIDER_INSET = 6;
export const EDITOR_TOGGLE_ICON_STROKE_WIDTH = 2;
