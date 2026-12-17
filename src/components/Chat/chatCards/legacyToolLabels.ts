/**
 * 已下线的远端会话专属工具的展示名。
 *
 * 这三个工具已经不存在了（发文件由宿主按 `artifact_report` 登记自动送达，另起对话与换模型
 * 由用户直接敲 `!new` / `!model`），但**历史记录是不可变的**：0.3.9 期间调用过它们的渠道
 * 对话仍存在库里。这张表删掉，那些轮次就会因为查不到展示名而整张卡片被隐藏，翻记录什么都
 * 看不到。所以它只保留读旧记录这一个用途，不要往里加新条目。
 */
export const LEGACY_REMOTE_TOOL_LABELS: Record<string, (t: (key: string) => string) => string> = {
  remote_send_file: (t) => t("tool.remoteSendFile"),
  remote_conversation: (t) => t("tool.remoteConversation"),
  remote_model: (t) => t("tool.remoteModel"),
};
