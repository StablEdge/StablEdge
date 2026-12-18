/** Host 每页最多返回的 segment 数。 */
export const CHAT_RENDER_PAGE_SEGMENT_LIMIT = 50;
/** Host 每页序列化内容软上限。 */
export const CHAT_RENDER_PAGE_MAX_BYTES = 128 * 1024;
/** 没在任何一栏打开的对话最多保留几份渲染页（按最近查看）；更多的删掉，再打开时重新取尾页。 */
export const CHAT_RENDER_PAGES_CLOSED_KEEP = 20;
/** 单轮超过该 parts 数时启用 part 级窗口。 */
export const CHAT_PART_WINDOW_THRESHOLD = 40;
/** part 级窗口初始保留的尾部数量。 */
export const CHAT_PART_WINDOW_INITIAL = 32;
/** 每次向前扩展的 part 数量。 */
export const CHAT_PART_WINDOW_BATCH = 24;
/** 接近分片开头时，从视口上方提前补一批；允许不足一像素的布局误差。 */
export const PART_PREFETCH_ABOVE_PX = 40;
export const PART_EDGE_EPSILON_PX = 1;
/** 夹紧到底后主动恢复跟随，即使未产生 scroll 也通知正文释放延后的折叠。 */
export const CHAT_FOLLOW_RESUMED = "sd-chat-follow-resumed";
/** 单个 Markdown render row 的字符软上限。 */
export const CHAT_MARKDOWN_ROW_CHAR_LIMIT = 16 * 1024;
/** 滚动停下多久后才裁剪远处轮次。 */
export const ROUND_WINDOW_IDLE_MS = 3000;
/** 视口上下各保留 `max(该值, 视口高) × ROUND_WINDOW_SCREENS` 以内的轮次。 */
export const ROUND_WINDOW_MIN_MARGIN_PX = 700;
export const ROUND_WINDOW_SCREENS = 2;
/** 裁剪后至少保留的轮次数。 */
export const ROUND_WINDOW_MIN_ROUNDS = 5;
/** 滚到窗口边缘时每次放回的轮次数。 */
export const ROUND_WINDOW_BATCH = 8;
/** "回到底部"/新发送把窗口重置为尾部时保留的轮次数。 */
export const ROUND_WINDOW_TAIL = 8;
/**
 * 占位条「加载起点」一次最多向前补的页数：续跑轮前的原轮可能有几百段（每页
 * CHAT_RENDER_PAGE_SEGMENT_LIMIT 段），补满仍没见到起点就停下，再点一次接着补。
 */
export const ROUND_START_MAX_PAGES = 20;
