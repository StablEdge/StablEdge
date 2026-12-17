/**
 * 发给手机的文字。手机没有桌面的文案表，收到什么显示什么，所以桥在发出前按桌面当前语言
 * 取好文案、配好标点（与状态行 bridgeStatusText.ts 同一做法）。
 *
 * 用户看得到的词句一律走 chat 文案表（`phoneText`），不在代码里写死；这里只管标点和拼接。
 */
import i18n from "i18next";
import { tChat } from "../../i18n/t";

/** 桌面当前语言的 chat 文案；文案表还没初始化（只在测试里）时退回 key。 */
export function phoneText(key: string, options?: Record<string, unknown>): string {
  const text: unknown = tChat(key, options);
  return typeof text === "string" && text ? text : key;
}

/** 中文界面用全角标点，其余语言用半角。 */
const isZh = () => (i18n.language ?? "").startsWith("zh");

/** 「标签：内容」里的冒号（半角的后面带一个空格）。 */
export const colon = () => (isZh() ? "：" : ": ");

/** 「标签：内容」；内容为空时只留标签。 */
export const labeled = (label: string, rest: string) =>
  rest ? `${label}${colon()}${rest}` : label;

/** 跟在名字后面的标题：中文用书名号，其余语言用引号。 */
export const quoted = (title: string) => (title ? (isZh() ? `「${title}」` : ` "${title}"`) : "");

/** 跟在正文后面的括注。 */
export const bracketed = (text: string) => (isZh() ? `（${text}）` : ` (${text})`);

/** 并列的名字 / 选项之间。 */
export const listJoiner = () => (isZh() ? "、" : ", ");

/** 并列的分句之间。 */
export const clauseJoiner = () => (isZh() ? "；" : "; ");
