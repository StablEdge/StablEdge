/**
 * 定时轮用户段的展示正文：`⏰ <标题>[ ⏳]` + 空行 + 要做的事。模型拿到的是要做的事原文
 * （`content`），展示正文只给聊天流里的系统轮提示条（`chat/system-turn` 的定时来源行与吸顶
 * 精简条）解析标题与「延迟执行」。是否定时轮看 `systemOrigin`，由 system-turn 体系判定。
 */
import {
  SCHEDULE_DELAYED_MARK,
  SCHEDULE_NOTICE_PREFIX,
  SCHEDULE_NOTICE_SEPARATOR,
} from "./constants";

const LINE_BREAKS = /\s*[\r\n]+\s*/g;

export function scheduledDisplayContent(title: string, prompt: string, delayed: boolean): string {
  const head = `${SCHEDULE_NOTICE_PREFIX}${title.replace(LINE_BREAKS, " ").trim()}`;
  return `${head}${delayed ? SCHEDULE_DELAYED_MARK : ""}${SCHEDULE_NOTICE_SEPARATOR}${prompt}`;
}

export interface ScheduledTurnText {
  title: string;
  delayed: boolean;
  prompt: string;
}

/** 解析展示正文；不是这个格式（如旧数据）时整段当作要做的事，标题为空。 */
export function parseScheduledTurnText(text: string): ScheduledTurnText {
  if (!text.startsWith(SCHEDULE_NOTICE_PREFIX)) return { title: "", delayed: false, prompt: text };
  const cut = text.indexOf(SCHEDULE_NOTICE_SEPARATOR);
  const headEnd = cut < 0 ? text.length : cut;
  let head = text.slice(SCHEDULE_NOTICE_PREFIX.length, headEnd);
  const delayed = head.endsWith(SCHEDULE_DELAYED_MARK);
  if (delayed) head = head.slice(0, -SCHEDULE_DELAYED_MARK.length);
  const prompt = cut < 0 ? "" : text.slice(cut + SCHEDULE_NOTICE_SEPARATOR.length);
  return { title: head.trim(), delayed, prompt };
}
