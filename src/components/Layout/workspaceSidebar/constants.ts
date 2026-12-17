/** 全局对话抽屉的展开状态 key。 */
export const SIDEBAR_DRAWER_KEY_GLOBAL = "global" as const;
export const SIDEBAR_DRAWER_KEY_PENDING_RECOVERY = "pending-recovery" as const;
export const SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT = "unresolved-project" as const;
/** CI/CD 对话抽屉的展开状态 key。 */
export const SIDEBAR_DRAWER_KEY_CICD = "cicd" as const;

const NO_THREAD_IDS: ReadonlySet<string> = new Set();

/**
 * 侧栏分桶。已绑定为 CI/CD 对话的只进 `cicd` 桶，项目抽屉的列表与计数都不含它们（方案 §13.1）。
 */
export function partitionSidebarThreads<T extends { id: string; workspaceUuid?: string | null }>(
  threads: T[],
  workspaceUuids: ReadonlySet<string>,
  orphanThreadIds: ReadonlySet<string>,
  cicdThreadIds: ReadonlySet<string> = NO_THREAD_IDS,
) {
  const global: T[] = [];
  const pendingRecovery: T[] = [];
  const unresolvedProject: T[] = [];
  const cicd: T[] = [];
  const byWorkspace = new Map<string, T[]>();
  for (const thread of threads) {
    const workspaceUuid = thread.workspaceUuid;
    if (cicdThreadIds.has(thread.id)) {
      cicd.push(thread);
    } else if (!workspaceUuid) {
      global.push(thread);
    } else if (workspaceUuids.has(workspaceUuid)) {
      const bucket = byWorkspace.get(workspaceUuid) ?? [];
      bucket.push(thread);
      byWorkspace.set(workspaceUuid, bucket);
    } else if (orphanThreadIds.has(thread.id)) {
      pendingRecovery.push(thread);
    } else {
      unresolvedProject.push(thread);
    }
  }
  return { global, pendingRecovery, unresolvedProject, cicd, byWorkspace };
}

/**
 * 当前对话应展开的抽屉：CI/CD 对话用 CI/CD 抽屉，绑了项目用项目 uuid，否则用全局。
 * 还没有选中对话时返回 `null`，避免一律默认撑开全局。
 */
export function drawerKeyForThread(
  thread: { id: string; workspaceUuid?: string | null } | null | undefined,
  workspaceUuids?: ReadonlySet<string>,
  orphanThreadIds?: ReadonlySet<string>,
  cicdThreadIds?: ReadonlySet<string>,
): string | null {
  if (!thread) return null;
  if (cicdThreadIds?.has(thread.id)) return SIDEBAR_DRAWER_KEY_CICD;
  if (!thread.workspaceUuid) return SIDEBAR_DRAWER_KEY_GLOBAL;
  if (!workspaceUuids || workspaceUuids.has(thread.workspaceUuid)) return thread.workspaceUuid;
  return orphanThreadIds?.has(thread.id)
    ? SIDEBAR_DRAWER_KEY_PENDING_RECOVERY
    : SIDEBAR_DRAWER_KEY_UNRESOLVED_PROJECT;
}

/**
 * 抽屉标题、对话标题与一级导航文字同列：pl-3 + 18 宽图标格 + gap-3（推导见 rowGeometry.ts）。
 * 没有前置图标的子行（成员列表、空状态）直接用这个左内边距落到同一列。
 */
export const SIDEBAR_ROW_TITLE_INSET_CLASS = "pl-sidebar-title-inset";

/** 侧栏行（抽屉标题 / 对话行）未选中时的文字色与悬停底色。 */
export const SIDEBAR_ROW_IDLE_CLASS =
  "text-fg-history-inactive hover:text-fg hover:bg-surface-hover";
/** 对话行未选中：默认淡色，悬停变 `--sidebar-fg`（设计稿 fork-sidebar「淡色」方案）。 */
export const SIDEBAR_THREAD_ROW_IDLE_CLASS =
  "text-fg-history-inactive hover:text-sidebar hover:bg-surface-hover";
/** 对话行选中。 */
export const SIDEBAR_THREAD_ROW_ACTIVE_CLASS = "bg-surface-active text-sidebar";
/** 侧栏行右键菜单打开时的高亮。 */
export const SIDEBAR_ROW_MENU_OPEN_CLASS = "bg-surface-hover text-fg";
/** 抽屉头 / 分组行共用的几何（不含左内边距，缩进按层级另取，见 sidebarRowDepth.ts）。 */
export const SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS =
  "group flex flex-1 min-w-0 items-center gap-3 pr-1.5 py-1.5 rounded-lg text-caption font-medium transition-colors cursor-pointer";
/** 项目抽屉标题行（可点击区域）：与一级导航同一套 px-3 + gap-3，标题 text-caption（字号方案 C）。 */
export const SIDEBAR_DRAWER_HEADER_CLASS = `${SIDEBAR_DRAWER_HEADER_LAYOUT_CLASS} pl-3`;
/** 抽屉展开后的内容容器：上下各留一档，不和相邻项目行贴在一起（用户 11-08 14:51）；收起时随 Collapse 卸载。 */
export const SIDEBAR_DRAWER_BODY_CLASS = "py-1 space-y-0.5";
/**
 * 行首 18 宽图标格：16 的图标居中。对话行只有静态类型带图标时才渲染它（threadLeadIcon），
 * 没有图标的对话文字直接落在图标格起点，与同层图标左缘对齐（用户 11-08 16:09）。
 */
export const SIDEBAR_ICON_CELL_CLASS =
  "flex w-sidebar-icon-cell shrink-0 items-center justify-center";

/** 抽屉头行尾的小按钮（「＋」新建对话、联调组小眼睛）共用的外观与图标尺寸。 */
export const SIDEBAR_DRAWER_ACTION_BUTTON_CLASS =
  "shrink-0 rounded-md p-0.5 text-fg-history-inactive transition-colors hover:bg-surface-active hover:text-fg";
export const SIDEBAR_DRAWER_ACTION_ICON_SIZE = 14;

/** 置顶图钉（项目抽屉头、分组行、对话行共用）：11 号实心、半透明，跟在标题旁，不进图标格。 */
export const SIDEBAR_PIN_MARK_SIZE = 11;
export const SIDEBAR_PIN_MARK_CLASS = "shrink-0 fill-current opacity-70";

/** 拖拽对话经过可放的落点（分组标题 / 项目标题 / 另一条对话）时的高亮。 */
export const SIDEBAR_DROP_ACTIVE_CLASS =
  "data-[drop-active=true]:bg-surface-active data-[drop-active=true]:text-fg data-[drop-active=true]:ring-1 data-[drop-active=true]:ring-brand";

/** 每个抽屉在置顶之后默认展示的最近条目数（原对话连同它的 fork 算一条，Q344）。 */
export const SIDEBAR_THREAD_FIRST_COUNT = 6;
/** 「加载更多」每次追加的条目数。 */
export const SIDEBAR_THREAD_BATCH = 10;

/** 每个工作区分组最多优先展示的置顶对话数量。 */
export const SIDEBAR_PINNED_THREAD_LIMIT = 10;

/** 本地工作区的 `kind` wire 值（与宿主 `storage::db::constants` 对齐）。 */
export const WORKSPACE_KIND_LOCAL = "local" as const;

/** SSH 远程工作区的 `kind` wire 值（与宿主 `storage::db::constants` 对齐）。 */
export const WORKSPACE_KIND_SSH = "ssh" as const;

/** 多项目联调组的 `kind` wire 值（与宿主 `storage::db::constants` 对齐）。 */
export const WORKSPACE_KIND_COMPOSITE = "composite" as const;

/** 联调组成员数下限（与宿主 `COMPOSITE_MIN_MEMBERS` 对齐）。 */
export const COMPOSITE_MIN_MEMBERS = 2;

/** 联调组成员数上限（与宿主 `COMPOSITE_MAX_MEMBERS` 对齐）。 */
export const COMPOSITE_MAX_MEMBERS = 8;

/** 联调组成员职责描述最大长度（与宿主对齐）。 */
export const COMPOSITE_ROLE_DESCRIPTION_MAX_CHARS = 200;

/**
 * 右键菜单选中后继续撑住悬浮抽屉的时长（ms）：菜单卸载即释放它的 hold，而菜单项动作
 * （如进入重命名、由其自身接手 hold）要等下一拍才执行，中间若无宽限抽屉会先收起。
 */
export const SIDEBAR_MENU_SELECT_HOLD_MS = 300;
