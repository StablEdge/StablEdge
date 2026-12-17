/**
 * 输入停顿多久后把草稿写入本地；清空（含发送）时立即写，不等防抖。800ms 让连续输入少写几次
 * localStorage（Q-286-3）；退出、粘贴附件落盘等时刻另有立即落盘，不靠防抖兜底。
 */
export const COMPOSER_DRAFT_SAVE_DEBOUNCE_MS = 800;

/** 最多保留多少条对话的草稿，超出时淘汰最久未改的（别的窗口删掉的对话仍靠它回收）。 */
export const COMPOSER_DRAFT_MAX_ENTRIES = 50;

/** 单条草稿的字符上限；超长内容不落盘，避免撑爆 localStorage 配额。 */
export const COMPOSER_DRAFT_MAX_CHARS = 100_000;

/** 尚未创建线程的「新对话」输入框使用的草稿键。 */
export const NEW_THREAD_DRAFT_KEY = "__new_thread__";

/**
 * 让所有输入框立即按编辑区当前内容落盘的窗口事件：插件把草稿变成真实对话前要先读到最新内容；
 * 粘贴附件拿到落盘路径后也发，免得路径只在防抖里。
 */
export const COMPOSER_DRAFT_FLUSH_EVENT = "stabledge:composer-draft-flush";

/**
 * 还原草稿时只给对话输入目录（`{thread}/in/`，粘贴 / 拖入的附件落在这里）里的图片补缩略图；
 * 其他路径只是用户引用的文件，不去读。
 */
export const DRAFT_THUMBNAIL_PATH_PATTERN = /[\\/]in[\\/][^\\/]+$/;

/**
 * 最近草稿环（Q-286-11）：一次操作从输入框拿掉至少这么多字（粘贴、剪切、全选后输入、清空都算）时，
 * 先把旧文本存一版，再弹「已替换 N 字 · 恢复」。
 */
export const DRAFT_LOSS_MIN_CHARS = 200;

/** 每个对话保留几版；全表对话数沿用 `COMPOSER_DRAFT_MAX_ENTRIES`。 */
export const DRAFT_HISTORY_PER_THREAD = 5;

/** 「已替换 N 字 · 恢复」提示停留时长。 */
export const DRAFT_LOSS_TOAST_MS = 8000;

export const DRAFT_LOSS_TOAST_TEST_ID = "composer-draft-loss-toast";

/**
 * 发送清空、撤销 / 重做这类「不算丢字」的信号在多久内有效：信号记下后紧接着的那次原文变化才认它，
 * 原文没变（没有下一次变化）时不会拖到很久以后误放过一次真的丢字。
 */
export const DRAFT_LOSS_SIGNAL_TTL_MS = 1000;

/** 右键菜单「恢复最近草稿」二级里每版显示的前几个字。 */
export const DRAFT_HISTORY_PREVIEW_CHARS = 30;
