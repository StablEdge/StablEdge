/** 服务器列表重读的去抖窗口：启停一个服务器会连发几条状态事件，合并成一次重读。 */
export const MCP_LIST_RELOAD_DEBOUNCE_MS = 200;

/** 列表重读耗时日志的前缀（debug 级，排查「打开 MCP 页要等很久」）。 */
export const MCP_LIST_LOG_TAG = "[mcp] list servers";

/** 卡片底部「正在连接…并获取工具…」那一格（启动中或本页刚启用、预热未返回）。 */
export const TEST_ID_CARD_TOOLS_CONNECTING = "mcp-card-tools-connecting";
