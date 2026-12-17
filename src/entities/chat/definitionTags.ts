/**
 * 用户消息里 definition 分段的标签名，与 `python/app/agent/prompts/definition.py` 的
 * `HEAD_TAG` / `BODY_TAG` / `FOOT_TAG` 一致。界面层只用它们识别并剥掉旧数据 `content` 里夹带的分段；
 * 工具结果末尾追加的那一段只存在于发送路径的 metadata 里，不会出现在 `content`，这里不列。
 */
export const DEFINITION_HEAD_TAG = "definition-head";
export const DEFINITION_BODY_TAG = "definition-body";
export const DEFINITION_FOOT_TAG = "definition-foot";
/** definition.py 转义正文里分段标签时只把开头的 `<` 换成它。 */
export const DEFINITION_ESCAPED_LT = "&lt;";
