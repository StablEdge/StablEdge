/** 气泡进出编辑的变形补间（定稿 .scratch-review/composer-dock-ui 交互说明 §12，方案 D）。 */

/** 外框高度 / 内边距 / 圆角 / 底色、模式条高度的补间时长。 */
export const BUBBLE_EDIT_MORPH_MS = 200;
/** 快起慢收，与 shared/ui/Collapse 同一条曲线。 */
export const BUBBLE_EDIT_MORPH_EASING = "cubic-bezier(0.2, 0, 0, 1)";
/** 进入时操作条比外框晚出现：延迟与时长都按总时长的比例。 */
export const BUBBLE_EDIT_BAR_DELAY_RATIO = 0.6;
export const BUBBLE_EDIT_BAR_IN_RATIO = 0.6;
/** 退出时操作条在前这一段先淡出。 */
export const BUBBLE_EDIT_BAR_OUT_RATIO = 0.3;
/** 操作条入场的起始下移量。 */
export const BUBBLE_EDIT_BAR_SHIFT = "translateY(4px)";
export const BUBBLE_EDIT_BAR_IN_EASING = "ease-out";
export const BUBBLE_EDIT_BAR_OUT_EASING = "ease-in";

/**
 * 气泡顶离列表可视区顶部不到这么多时不钉外框（退回方案 B）：模式条往上长会落到可视区外。
 * 等于模式条高度（h-6 + mb-2，根字号 15 时 30px）。
 */
export const BUBBLE_EDIT_ANCHOR_MIN_TOP_PX = 30;
/**
 * 点击到真正进入编辑之间超过这么久（要先载入历史）就不补间、不钉：量到的起点和位置已经旧了，
 * 期间用户可能滚过列表。
 */
export const BUBBLE_EDIT_CAPTURE_STALE_MS = 300;

/**
 * 吸顶的最新一轮外层带这个属性（ChatMessageList 的 bubblePinned 时才加）。直接认 DOM，
 * 不经 TurnBlock → MessageBubble 一路传 prop。
 */
export const PINNED_LEAD_SELECTOR = "[data-chat-pinned-lead]";
