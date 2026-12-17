/**
 * 版本说明正文的取标题 / 去标题（原 AnnouncementPanel 内的两个函数搬到这里，消息中心共用）。
 */
import type { ChangelogEntry } from "../../generated/commands";

const HEADING_LINE = /^#{1,6}\s+/;
const LEADING_HEADING_BLOCK = /^#{1,6}\s+.*(?:\r?\n)+/;
const LINE_BREAK = /\r?\n/;

/** 正文里第一行 markdown 标题的文字；没有标题返回 null。 */
export function getReleaseNoteHeading(entry: Pick<ChangelogEntry, "body">): string | null {
  const firstHeading = entry.body.split(LINE_BREAK).find((line) => HEADING_LINE.test(line.trim()));
  return firstHeading?.replace(HEADING_LINE, "").trim() || null;
}

/** 去掉开头那一行标题后的正文（标题已单独显示）。 */
export function getReleaseNoteBody(entry: Pick<ChangelogEntry, "body">): string {
  return entry.body.replace(LEADING_HEADING_BLOCK, "").trimStart();
}
