/** 本轮合成通知（`turnSummaryNotifications`）的常量。 */

/** 合成通知的 tag 前缀；与卡片自己的 tag（`approval:` / `question:` / `plan:`）互不重叠。 */
export const TURN_SUMMARY_TAG_PREFIX = "turn:";

/**
 * 「已回复」类信息通知的 tag 前缀，后接对话 id：同一对话连续答完，新的一条替换旧的，
 * 用户看到这个对话后按它撤回（用户 12-09 定乙）。
 */
export const REPLY_NOTIFY_TAG_PREFIX = "reply:";

/** 通知正文里回复第一行最多写多少字，超出加省略号。 */
export const REPLY_EXCERPT_MAX_CHARS = 80;
export const REPLY_EXCERPT_ELLIPSIS = "…";

/**
 * 正常 done 之后、真正发出合成通知之前等晚到产物的窗口。产物在宿主落库后才推 `file_output`，
 * 常比 done 帧晚几百毫秒；1.5 秒足够收齐，又不会让完成提醒显得迟钝。
 */
export const COMPLETION_ARTIFACT_WINDOW_MS = 1500;
