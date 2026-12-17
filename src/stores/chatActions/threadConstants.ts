/** 持久化默认标题 sentinel（空 = 未命名；展示见 resolveThreadDisplayTitle）。 */
export const DEFAULT_THREAD_TITLE = "";

/** 前端新建对话的 id 前缀（随机部分见 `chatIds.createThreadId`）。 */
export const THREAD_ID_PREFIX = "thread-";

/** 重命名输入最大长度，避免列表标题过长影响侧栏布局。 */
export const THREAD_TITLE_MAX_LENGTH = 60;

/**
 * 用户主动删对话的入口（侧栏删除与多选删除、岛对话删除、手机随行删除）传给 `deleteThread`：
 * 连带删它的子代理对话。其余自动删除（回滚、团队办公室、任务构建器、删项目等）不传（Q-286-6）。
 */
export const USER_THREAD_DELETE = { cascadeSubagents: true } as const;
