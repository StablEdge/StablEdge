/**
 * 同事提示条上的文字（纯函数）。同事和外部人员写的名字、标题只当纯文本拼进去，超出的由界面截断。
 */
import type { TFunction } from "i18next";
import { formatClockTime, formatMessageTime } from "../../notifications/formatShortTime";
import {
  STRIP_BRIEF_KEY,
  STRIP_FALLBACK_NAME_KEY,
  STRIP_BRIEF_MAX,
  STRIP_I18N,
  STRIP_I18N_NS,
  STRIP_LINE_KEY,
} from "./stripConstants";
import type { ColleagueStripItem } from "./stripItems";

type Translate = TFunction<typeof STRIP_I18N_NS>;

/**
 * 名字；拿不到显示名时按事件给兜底称呼：新单是外部人员发来的，系统通知那一套的按种类（待办、对话、
 * 联系人、通知），其余是同事。
 */
export function stripActorName(item: ColleagueStripItem, t: Translate): string {
  if (item.actor.display) return item.actor.display;
  return t(STRIP_FALLBACK_NAME_KEY[item.kind] ?? STRIP_I18N.FALLBACK_COLLEAGUE);
}

/** 名字后面那句话，如「回复了你的转发：……」；没有标题时只有前半句。 */
export function stripLineText(item: ColleagueStripItem, t: Translate): string {
  const key = STRIP_LINE_KEY[item.kind];
  const action = key ? t(key) : "";
  const title = item.title.trim();
  return title ? t(STRIP_I18N.WITH_TITLE, { action, title }) : action;
}

/** 合成一行时的摘要，如「张三 回复了转发，王五 派来 1 个任务…」；顺序跟条目一致（从新到旧）。 */
export function stripBriefText(items: readonly ColleagueStripItem[], t: Translate): string {
  const parts = items.slice(0, STRIP_BRIEF_MAX).map((item) => {
    const key = STRIP_BRIEF_KEY[item.kind];
    return t(STRIP_I18N.BRIEF, { name: stripActorName(item, t), action: key ? t(key) : "" });
  });
  const more = items.length > STRIP_BRIEF_MAX ? t(STRIP_I18N.BRIEF_MORE) : "";
  return `${parts.join(t(STRIP_I18N.BRIEF_SEPARATOR))}${more}`;
}

function isSameDay(left: Date, right: Date): boolean {
  return left.toDateString() === right.toDateString();
}

/** 展开列表里的时间：当天只写时:分，其余按消息时间的写法；拿不到时间返回空串。 */
export function stripTimeText(at: number, now: Date = new Date()): string {
  if (at <= 0) return "";
  const date = new Date(at);
  return isSameDay(date, now) ? formatClockTime(date) : formatMessageTime(date, { now });
}
