/**
 * 统一列表的搜索、筛选与来源标签常量（Q175 D1b，设计稿 v3 第二节）。D1a 的 `constants.ts`
 * 管视图与分组，这里只放 D1b 新增的部分。
 */
import { BUILTIN_ISSUE_SOURCES } from "../../../generated/platformSpec";
import {
  PAGE_FILTER_BUTTON_ACTIVE_CLASS,
  PAGE_FILTER_BUTTON_CLASS,
  PAGE_FILTER_CLEAR_CLASS,
  PAGE_FILTER_ICON_SIZE,
  PAGE_FILTER_PANEL_CLASS,
  PAGE_FILTER_POPOVER_OFFSET,
  PAGE_FILTER_SECTION_TITLE_CLASS,
} from "../../../shared/ui/pageHeaderStyles";
import type { ToneTagTone } from "../../../shared/ui/ToneTag";

/**
 * 来源标签的类别（v3：Agent / GitHub / 飞书 / 同事 / 本人 / Team，0.4.7 P1 加「外部平台」），
 * 顺序即筛选里的顺序。规格表（`generated/platformSpec.ts`）里的外部平台按 `ui.tagGroup` 归类，
 * 归不进前六类的落到 `external`。
 */
export const SOURCE_TAG_KEYS = [
  "agent",
  "github",
  "feishu",
  "colleague",
  "self",
  "team",
  "external",
] as const;
export type SourceTagKey = (typeof SOURCE_TAG_KEYS)[number];
/** 规格表里登记、但前面几类都归不进去的外部平台。 */
export const EXTERNAL_SOURCE_TAG: SourceTagKey = "external";

type BuiltinIssueSource = (typeof BUILTIN_ISSUE_SOURCES)[number];

/**
 * 内置来源（宿主 `IssueSource` 的固定变体）归到哪类：手动、选中文字、系统提醒都是「本人」；飞书项目并入飞书。
 * 外部平台不在这里，按规格表归类（`issueFilter.sourceTagOf`）。
 */
export const SOURCE_TAG_OF: Readonly<Record<BuiltinIssueSource, SourceTagKey>> = {
  manual: "self",
  selection: "self",
  system_reminder: "self",
  github: "github",
  feishu: "feishu",
  feishu_project: "feishu",
  team: "team",
  agent: "agent",
  colleague: "colleague",
};

/** 本人发起的不画来源标签（v3 稿里手动任务没有小标签），筛选里仍可选「本人」。 */
export const HIDDEN_SOURCE_TAGS: readonly SourceTagKey[] = ["self"];

/** 来源标签的语义色。 */
export const SOURCE_TAG_TONE: Readonly<Record<SourceTagKey, ToneTagTone>> = {
  agent: "info",
  github: "neutral",
  feishu: "info",
  colleague: "success",
  self: "neutral",
  team: "warning",
  external: "neutral",
};

/** 负责人筛选：我自己 / Agent / 还没指派（待接入）。 */
export const ASSIGNEE_FILTER_KEYS = ["self", "agent", "none"] as const;
export type AssigneeFilterKey = (typeof ASSIGNEE_FILTER_KEYS)[number];
export const UNASSIGNED_FILTER_KEY: AssigneeFilterKey = "none";

/** 筛选项里的「全部」。 */
export const FILTER_ALL = "all";
export type FilterAll = typeof FILTER_ALL;

/** 搜索框最多收的字数（防止误粘一大段文字拖慢逐行匹配）。 */
export const ISSUE_FILTER_QUERY_MAX_CHARS = 200;
/** 关键词按空白拆开，各词都要命中。 */
export const ISSUE_FILTER_TOKEN_SPLIT = /\s+/;

/** 来源标签可点时，键盘上这两个键等同点击。 */
export const SOURCE_TAG_ACTIVATE_KEYS: readonly string[] = ["Enter", " "];
export const SOURCE_TAG_LINK_CLASS = "cursor-pointer hover:underline focus-visible:underline";

/** 筛选面板与按钮的样式：取公共常量（对话定时页同一套）。 */
export const FILTER_PANEL_CLASS = PAGE_FILTER_PANEL_CLASS;
export const FILTER_SECTION_TITLE_CLASS = PAGE_FILTER_SECTION_TITLE_CLASS;
export const FILTER_BUTTON_CLASS = PAGE_FILTER_BUTTON_CLASS;
export const FILTER_BUTTON_ACTIVE_CLASS = PAGE_FILTER_BUTTON_ACTIVE_CLASS;
export const FILTER_CLEAR_CLASS = PAGE_FILTER_CLEAR_CLASS;
export const FILTER_POPOVER_OFFSET = PAGE_FILTER_POPOVER_OFFSET;
export const FILTER_ICON_SIZE = PAGE_FILTER_ICON_SIZE;
