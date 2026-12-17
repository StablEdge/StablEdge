/** 对话里记忆卡片的常量：档位文案键、配色与 memory 工具的入参字段名（`app/tools/memory_inputs.py`）。 */
import type { ToneTagTone } from "../../../shared/ui/ToneTag";
import {
  MEMORY_KIND,
  MEMORY_SCOPE,
  type MemoryKind,
  type MemoryScope,
} from "../../../generated/memoryProtocol";

export const MEMORY_TOOL = "memory";

export const MEMORY_ACTION_READ = "read";
export const MEMORY_ACTION_SEARCH = "search";
export const MEMORY_ACTION_GET = "get";
export const MEMORY_ACTION_APPEND = "append";
export const MEMORY_ACTION_UPDATE = "update";
export const MEMORY_ACTION_FORGET = "forget";

export type MemoryWriteAction =
  | typeof MEMORY_ACTION_APPEND
  | typeof MEMORY_ACTION_UPDATE
  | typeof MEMORY_ACTION_FORGET;

export const MEMORY_READ_ACTIONS: ReadonlySet<string> = new Set([
  MEMORY_ACTION_READ,
  MEMORY_ACTION_SEARCH,
  MEMORY_ACTION_GET,
]);

/** 旧会话里的细粒度工具名 → 统一 memory 工具的 action。 */
export const LEGACY_MEMORY_WRITE_TOOLS: Readonly<Record<string, MemoryWriteAction>> = {
  memory_append: MEMORY_ACTION_APPEND,
  memory_update: MEMORY_ACTION_UPDATE,
  memory_forget: MEMORY_ACTION_FORGET,
};
export const LEGACY_MEMORY_READ_TOOLS: Readonly<Record<string, string>> = {
  memory_read: MEMORY_ACTION_READ,
  memory_search: MEMORY_ACTION_SEARCH,
  memory_get: MEMORY_ACTION_GET,
};

export const MEMORY_FIELD_ACTION = "action";
export const MEMORY_FIELD_SCOPE = "scope";
export const MEMORY_FIELD_KIND = "kind";
export const MEMORY_FIELD_MEMORY_ID = "memory_id";
export const MEMORY_FIELD_TITLE = "title";
export const MEMORY_FIELD_TEXT = "text";
/** append 的旧参数名，历史对话里仍会出现。 */
export const MEMORY_FIELD_NOTE = "note";
export const MEMORY_FIELD_QUERY = "query";

/** 卡片里记忆名的最大显示长度。 */
export const MEMORY_CARD_NAME_MAX_CHARS = 40;
export const MEMORY_CARD_ELLIPSIS = "…";

/**
 * 会话级记忆的范围：只属于当前对话、不分种类；不在长期记忆条目协议里，
 * 值与 Rust `THREAD_MEMORY_SCOPE`、Python `MEMORY_SCOPE_THREAD` 一致。
 */
export const MEMORY_SCOPE_THREAD = "thread";
/** 会话级条目编号前缀：update / forget 不带范围，结果里又没有条目时凭它认档位。 */
export const THREAD_MEMORY_ID_PREFIX = "tm-";
/** 卡片能显示的全部范围：长期记忆两档加本对话。 */
export type MemoryCardScope = MemoryScope | typeof MEMORY_SCOPE_THREAD;

/** 只知道范围、不知道种类时（读取整个范围）用的档位文案；本对话记忆永远用它。 */
export const MEMORY_SCOPE_LABEL_KEYS: Readonly<Record<MemoryCardScope, string>> = {
  [MEMORY_SCOPE.USER]: "memory.tier.user",
  [MEMORY_SCOPE.PROJECT]: "memory.tier.project",
  [MEMORY_SCOPE_THREAD]: "memory.tier.thread",
};

export const MEMORY_TIER_LABEL_KEYS: Readonly<Record<MemoryScope, Record<MemoryKind, string>>> = {
  [MEMORY_SCOPE.USER]: {
    [MEMORY_KIND.DEEP]: "memory.tier.userDeep",
    [MEMORY_KIND.EXPERIENCE]: "memory.tier.userExperience",
  },
  [MEMORY_SCOPE.PROJECT]: {
    [MEMORY_KIND.DEEP]: "memory.tier.projectDeep",
    [MEMORY_KIND.EXPERIENCE]: "memory.tier.projectExperience",
  },
};

/** 三档范围三种颜色，一眼分清写到了哪里。 */
export const MEMORY_SCOPE_TONES: Readonly<Record<MemoryCardScope, ToneTagTone>> = {
  [MEMORY_SCOPE.USER]: "warning",
  [MEMORY_SCOPE.PROJECT]: "success",
  [MEMORY_SCOPE_THREAD]: "info",
};

/** 写入成功后卡片标题的动词。 */
export const MEMORY_DONE_VERB_KEYS: Readonly<Record<MemoryWriteAction, string>> = {
  [MEMORY_ACTION_APPEND]: "memory.card.saved",
  [MEMORY_ACTION_UPDATE]: "memory.card.updated",
  [MEMORY_ACTION_FORGET]: "memory.card.forgotten",
};
export const MEMORY_CARD_NAME_KEY = "memory.card.name";
