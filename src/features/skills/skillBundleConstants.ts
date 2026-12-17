/** 合集来源类型（宿主 `skill_bundle.kind`）。未识别的取值按 directory 文案显示。 */
export const BUNDLE_KIND = {
  cli: "cli",
  directory: "directory",
  repo: "repo",
  manual: "manual",
} as const;
export type BundleKind = (typeof BUNDLE_KIND)[keyof typeof BUNDLE_KIND];

export const BUNDLE_SUBTITLE_KEY: Record<BundleKind, string> = {
  cli: "bundle.subtitle.cli",
  directory: "bundle.subtitle.directory",
  repo: "bundle.subtitle.repo",
  manual: "bundle.subtitle.manual",
};

/** 合集名最大字符数（与宿主 `MAX_BUNDLE_NAME_CHARS` 一致）。 */
export const BUNDLE_NAME_MAX_CHARS = 80;

/**
 * 整组卸载时只移出合集、不删除的来源（与宿主 `BUNDLE_UNINSTALL_KEEP_SOURCES` 一致）。任何来源
 * 都能归进合集（用户 11-18），但内置、插件携带、企业下行、市场与第三方库的去留归各自的通道。
 */
export const BUNDLE_UNINSTALL_KEEP_SOURCES: ReadonlySet<string> = new Set([
  "builtin",
  "plugin",
  "enterprise_managed",
  "marketplace",
  "thirdparty",
]);

/** 整组启停不动的来源（与宿主 `BUNDLE_TOGGLE_SKIPPED_SOURCES` 一致）：企业下行的启用归企业安装记录。 */
export const BUNDLE_TOGGLE_SKIPPED_SOURCES: ReadonlySet<string> = new Set(["enterprise_managed"]);

/** 拖拽落点的 DOM 标记：落点种类与 id（Skill uuid / 合集 id；空白区为空串）。 */
export const SKILL_DROP_KIND_ATTR = "data-skill-drop-kind";
export const SKILL_DROP_ID_ATTR = "data-skill-drop-id";
export const SKILL_DROP_SELECTOR = `[${SKILL_DROP_KIND_ATTR}]`;
export const SKILL_DROP_KIND = {
  skill: "skill",
  bundle: "bundle",
  area: "area",
} as const;
export type SkillDropKind = (typeof SKILL_DROP_KIND)[keyof typeof SKILL_DROP_KIND];

/** 按下后移动超过这么多像素才算拖（之前松手仍是点击，与看板同值）。 */
export const SKILL_DRAG_START_DISTANCE = 5;
/** 按在这些元素上不开始拖（卡片里的按钮、链接照常点）。 */
export const SKILL_DRAG_IGNORE_SELECTOR = "button, a, input, textarea, [role='link']";
/** 影子标签相对指针的偏移，免得挡住落点。 */
export const SKILL_DRAG_GHOST_OFFSET = 12;
/** 拖拽中按这个键取消；只有主键（左键）按下才开始拖。 */
export const SKILL_DRAG_CANCEL_KEY = "Escape";
export const SKILL_DRAG_PRIMARY_BUTTON = 0;

/** 拖拽样式：可落下的卡片 / 合集描一圈主色；被拖的卡片变淡；成员拖到空白处时整片区域虚线框。 */
export const SKILL_DROP_OK_CLASS = "rounded-2xl ring-2 ring-brand";
export const SKILL_DRAGGING_CLASS = "opacity-50";
export const SKILL_DROP_AREA_CLASS =
  "rounded-2xl outline-dashed outline-2 outline-offset-4 outline-brand";
export const SKILL_DRAG_GHOST_CLASS =
  "pointer-events-none fixed z-50 max-w-xs space-y-0.5 rounded-xl bg-surface-elevated px-3 py-2 shadow-chat-pop";

/** 已装载页多选的范围名与 DOM 标记（清空选区的空白判定用）。 */
export const LOADED_SKILL_SELECTION_SCOPE = "loaded-skills";
export const LOADED_SKILL_AREA_ATTR = "data-loaded-skill-area";
export const LOADED_SKILL_ITEM_ATTR = "data-loaded-skill-item";
export const LOADED_SKILL_AREA_SELECTOR = `[${LOADED_SKILL_AREA_ATTR}]`;
export const LOADED_SKILL_ITEM_SELECTOR = `[${LOADED_SKILL_ITEM_ATTR}]`;

/** 合集操作进行中时 `busyId` 的占位（新建合集还没有 id）。 */
export const BUNDLE_BUSY_NEW = "__new__";

/** #14 合集卡片默认折叠；展开状态只存在内存里（本次会话），不落盘。 */
export const BUNDLE_DEFAULT_EXPANDED = false;

/** 合集徽标配色（与来源徽标同一套 soft token）。 */
export const BUNDLE_BADGE_CLASS =
  "rounded-full bg-brand-soft px-2 py-0.5 text-micro font-medium text-brand";
export const BUNDLE_PARTIAL_BADGE_CLASS =
  "rounded-full border border-brand-border px-2 py-0.5 text-micro font-medium text-brand";
/** 成员小标签：名字过长时在所在行内省略，不把卡片撑出网格列。 */
export const BUNDLE_MEMBER_CHIP_CLASS =
  "max-w-full truncate rounded-md bg-surface-card-control px-2 py-0.5 text-caption text-fg-muted";

/** 展开区占满整行。 */
export const BUNDLE_EXPANDED_ROW_CLASS =
  "col-span-full space-y-3 rounded-2xl bg-surface-active p-4";
