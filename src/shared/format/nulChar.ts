/**
 * U+0000（NUL）：粘贴或文件内容里偶尔夹带，肉眼不可见；原样发给上游时 PostgreSQL jsonb 拒收，
 * 写库失败后这条对话之后每一轮都会失败。用户输入在进入输入框和序列化发送前都要剥掉。
 */
export const NUL_CHAR = "\u0000";

/** 去掉文本里所有的 NUL；不含 NUL 时原样返回同一个字符串。 */
export function stripNul(text: string): string {
  return text.includes(NUL_CHAR) ? text.replaceAll(NUL_CHAR, "") : text;
}
