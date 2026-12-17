/**
 * 云知识库列表 / 网格共用的纯函数：目录判断、排序、时间与上传者文案、网格里的中间省略。
 * 数据全部取自现有 StorageObject（updated_at、size_bytes、created_by），不依赖后端新字段。
 */
import type { TFunction } from "i18next";
import type { StorageFolderEntry, StorageObject } from "../../api/storageApi";
import { formatMessageTime, parseHostTime } from "../../features/notifications/formatShortTime";
import { KIND_AVATAR_TONE, type KindAvatarTone } from "../../shared/ui/kindAvatarConstants";

export type CloudListEntry = StorageFolderEntry | StorageObject;

export const CLOUD_VIEW = { LIST: "list", GRID: "grid" } as const;
export type CloudViewMode = (typeof CLOUD_VIEW)[keyof typeof CLOUD_VIEW];
/** 视图偏好键；缺省列表（第 24 件用户选 A 版）。 */
export const CLOUD_VIEW_PREF = "knowledgeBase.cloudView";

export const CLOUD_SORT = { NAME: "name", UPDATED: "updated" } as const;
export type CloudSortKey = (typeof CLOUD_SORT)[keyof typeof CLOUD_SORT];
export interface CloudSort {
  key: CloudSortKey;
  desc: boolean;
}
/** 默认按修改时间倒序。 */
export const CLOUD_DEFAULT_SORT: CloudSort = { key: CLOUD_SORT.UPDATED, desc: true };

/** 网格卡片名字最多占的宽度单位（全角字 2、半角字 1）：128px 卡片两行 caption 字号留余量。 */
export const GRID_NAME_MAX_UNITS = 32;
/** 中间省略时扩展名前保留的尾巴宽度单位。 */
const ELLIPSIS_TAIL_UNITS = 6;
/** 超过这个长度的「扩展名」不当扩展名（如「v1.0 正式发布稿」里的点）。 */
const MAX_EXTENSION_CHARS = 8;
const ELLIPSIS = "…";
const ELLIPSIS_UNITS = 2;
/** CJK 部首起点：此后的字符按全角宽度计。 */
const WIDE_CHAR_START = 0x2e80;

export function isCloudFolder(entry: CloudListEntry): boolean {
  return "folder_code" in entry || entry.object_kind === "folder";
}

export function cloudObject(entry: CloudListEntry): StorageObject | null {
  return "object_kind" in entry ? entry : null;
}

/** 打开按钮的读屏名：文件夹「打开文件夹 X」，文件「查看文件 X」。 */
export function openEntryLabel(t: TFunction<"kb">, entry: CloudListEntry): string {
  return isCloudFolder(entry)
    ? t("cloud.openFolder", { name: entry.name })
    : t("cloud.preview.open", { name: entry.name });
}

function charUnits(char: string): number {
  return (char.codePointAt(0) ?? 0) >= WIDE_CHAR_START ? 2 : 1;
}

function textUnits(chars: readonly string[]): number {
  return chars.reduce((sum, char) => sum + charUnits(char), 0);
}

/** 从头（或从尾）取不超过 budget 宽度的字符。 */
function takeUnits(chars: readonly string[], budget: number, fromEnd: boolean): string[] {
  const picked: string[] = [];
  let used = 0;
  const ordered = fromEnd ? [...chars].reverse() : chars;
  for (const char of ordered) {
    const width = charUnits(char);
    if (used + width > budget) break;
    picked.push(char);
    used += width;
  }
  return fromEnd ? picked.reverse() : picked;
}

/**
 * 长文件名中间省略、保留扩展名：「价格与套餐对照…版本三.xlsx」。没超长原样返回；
 * 全名由调用方放进悬停提示。
 */
export function middleEllipsis(name: string, maxUnits = GRID_NAME_MAX_UNITS): string {
  const chars = Array.from(name);
  if (textUnits(chars) <= maxUnits) return name;
  const dot = chars.lastIndexOf(".");
  const hasExtension = dot > 0 && chars.length - dot - 1 <= MAX_EXTENSION_CHARS;
  const base = hasExtension ? chars.slice(0, dot) : chars;
  const extension = hasExtension ? chars.slice(dot) : [];
  const room = maxUnits - textUnits(extension) - ELLIPSIS_UNITS;
  const tailBudget = Math.min(ELLIPSIS_TAIL_UNITS, Math.floor(room / 2));
  const tail = takeUnits(base, tailBudget, true);
  const head = takeUnits(base, room - textUnits(tail), false);
  return `${head.join("")}${ELLIPSIS}${tail.join("")}${extension.join("")}`;
}

function updatedAtMs(entry: CloudListEntry): number {
  const object = cloudObject(entry);
  return parseHostTime(object?.updated_at ?? object?.created_at)?.getTime() ?? 0;
}

/** 文件夹在前；同类里按选定列排序（名称按自然序，时间缺失的按最早算）。只排当前页。 */
export function sortCloudEntries<T extends CloudListEntry>(entries: readonly T[], sort: CloudSort) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const direction = sort.desc ? -1 : 1;
  return [...entries].sort((a, b) => {
    const folderOrder = Number(isCloudFolder(b)) - Number(isCloudFolder(a));
    if (folderOrder !== 0) return folderOrder;
    const diff =
      sort.key === CLOUD_SORT.NAME
        ? collator.compare(a.name, b.name)
        : updatedAtMs(a) - updatedAtMs(b);
    return diff === 0 ? collator.compare(a.name, b.name) : diff * direction;
  });
}

/** 修改时间：今天 10:42 / 周五 18:30 / 11月28日 16:05；没有时间返回 null。 */
export function cloudUpdatedText(entry: CloudListEntry, now?: Date): string | null {
  const object = cloudObject(entry);
  const date = parseHostTime(object?.updated_at ?? object?.created_at);
  return date ? formatMessageTime(date, { withTime: true, now }) : null;
}

export function cloudUploaderName(entry: CloudListEntry): string | null {
  const name = cloudObject(entry)?.created_by?.display_name?.trim();
  return name ? name : null;
}

const UPLOADER_TONES: readonly KindAvatarTone[] = [
  KIND_AVATAR_TONE.BRAND,
  KIND_AVATAR_TONE.SUCCESS,
  KIND_AVATAR_TONE.INFO,
];

/** 上传者头像底色：按名字稳定取一档，同一个人在各行颜色一致。 */
export function uploaderTone(name: string): KindAvatarTone {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return UPLOADER_TONES[hash % UPLOADER_TONES.length];
}

/** 原生文档没有扩展名，按 Markdown 取图标。 */
export function cloudIconFileName(entry: CloudListEntry): string {
  const object = cloudObject(entry);
  if (object?.object_kind === "doc" && !/\.[^.]+$/.test(entry.name)) return `${entry.name}.md`;
  return entry.name;
}
