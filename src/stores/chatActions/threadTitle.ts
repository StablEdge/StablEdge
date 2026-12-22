import { tChat } from "../../i18n/t";
import { getLocale } from "../../i18n";
import { logger } from "../../platform/log";
import { sidecarPostJson } from "../../platform/sidecar";
import { useModelStore } from "../modelStore";
import { isChatCapable, type ChatModel } from "../modelCatalog";
import { DEFAULT_THREAD_TITLE } from "./threadConstants";
import { stripSpacesExceptBetweenAlnum } from "../../shared/text/stripSpacesExceptBetweenAlnum";

/** 侧栏按可用宽度省略显示，完整标题悬停可见；上限只防止模型输出整段话。 */
const GENERATED_TITLE_LIMITS = { chars: 30, words: 12 };
/** 没拿到模型标题时用首条消息的第一句兜底，比模型标题宽松一些。 */
const FALLBACK_TITLE_LIMITS = { chars: 40, words: 16 };
/** 只规整不截断，用来判断模型标题是否超限。 */
const UNLIMITED_TITLE_LIMITS = {
  chars: Number.POSITIVE_INFINITY,
  words: Number.POSITIVE_INFINITY,
};
const SENTENCE_END_RE = /[。！？!?；;\n]/u;
const TRAILING_PUNCTUATION_RE = /[\s。！？!?；;，,、.：:…]+$/u;
const NO_SPACE_SCRIPT_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u;
const namedThreadIds = new Set<string>();

/** 历史硬编码或未命名会话标题；展示时映射为当前 locale 默认名。 */
const LEGACY_DEFAULT_TITLES = new Set([
  DEFAULT_THREAD_TITLE,
  "新对话",
  "新建对话",
  "新對話",
  "新建對話",
  "New Agent",
  "New chat",
  "New conversation",
  "Nueva conversación",
  "Nouvelle conversation",
  "Nova conversa",
  "Neue Konversation",
  "Новый разговор",
  "محادثة جديدة",
  "새 대화",
  "নতুন কথোপকথন",
  "Perbualan baru",
  "การสนทนาใหม่",
]);

export function isDefaultThreadTitle(title: string): boolean {
  return LEGACY_DEFAULT_TITLES.has(title.trim());
}

/** 会话列表 / 标签栏展示用标题（默认名随界面语言切换）。 */
export function resolveThreadDisplayTitle(title: string): string {
  return isDefaultThreadTitle(title) ? tChat("tabs.defaultTitle") : title;
}

export function normalizeGeneratedThreadTitle(
  raw: string,
  limits: { chars: number; words: number } = GENERATED_TITLE_LIMITS,
): string {
  const stripped = raw
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .replace(/^#{1,6}\s*/, "")
    .replace(/^(标题|對話標題|对话标题|名称|名稱|title|conversation title|name)\s*[:：]\s*/i, "")
    .replace(/^#{1,6}\s*/, "")
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!NO_SPACE_SCRIPT_RE.test(stripped)) {
    return stripped.split(" ").slice(0, limits.words).join(" ");
  }
  // 去掉中日韩文字旁的空格，只保留两个拉丁词 / 数字之间的空格（「查下 claude code」→「查下claude code」）。
  // 不用含 lookbehind 的正则（macOS 12 自带 WebKit 15.x 不支持），等价实现见 stripSpacesExceptBetweenAlnum。
  const compact = stripSpacesExceptBetweenAlnum(stripped);
  return Array.from(compact).slice(0, limits.chars).join("");
}

export function fallbackThreadTitle(firstUserMessage: string): string {
  const text = firstUserMessage
    .replace(/<office-ref:[^>]+>/g, "")
    .replace(/<ref:[^>]+>/g, "")
    .replace(/<file:[^>]+>/g, "")
    .trim();
  const firstSentence = text.split(SENTENCE_END_RE).find((part) => part.trim()) ?? "";
  const title = normalizeGeneratedThreadTitle(firstSentence, FALLBACK_TITLE_LIMITS).replace(
    TRAILING_PUNCTUATION_RE,
    "",
  );
  return title || DEFAULT_THREAD_TITLE;
}

/**
 * 发送时是否自动命名：只在本轮带用户消息、对话里还没有用户消息、且标题仍是默认名时命名。
 * 用户手动改过名、或 Agent 新建对话时给了标题，首条消息都不再覆盖它。
 * 对话不在列表里时拿不到标题，按默认名处理（与以前一致）。
 */
export function shouldAutoNameThread(
  resumeLike: boolean,
  segments: ReadonlyArray<{ role: string }>,
  threads: ReadonlyArray<{ id: string; title: string }>,
  threadId: string,
): boolean {
  if (resumeLike) return false;
  if (segments.some((segment) => segment.role === "user")) return false;
  const title = threads.find((thread) => thread.id === threadId)?.title;
  return title === undefined || isDefaultThreadTitle(title);
}

export function claimThreadTitleGeneration(threadId: string): boolean {
  if (!threadId || namedThreadIds.has(threadId)) return false;
  namedThreadIds.add(threadId);
  return true;
}

/** 估算一次命名请求的量级（系统提示 + 首条消息 / 一行标题），只用于比较模型贵贱。 */
const NAMING_INPUT_TOKENS = 300;
const NAMING_OUTPUT_TOKENS = 20;

/** 估算花费；价格未知或算出来 ≤ 0（0/0 价多半是没填）都当未知，不当「最便宜」（P-034）。 */
function namingCost(model: ChatModel): number {
  const input = Number.parseFloat(model.pricing?.price_per_million_input_tokens ?? "");
  const output = Number.parseFloat(model.pricing?.price_per_million_output_tokens ?? "");
  if (!Number.isFinite(input) || !Number.isFinite(output)) return Number.POSITIVE_INFINITY;
  const cost = input * NAMING_INPUT_TOKENS + output * NAMING_OUTPUT_TOKENS;
  return cost > 0 ? cost : Number.POSITIVE_INFINITY;
}

/**
 * 命名模型：只在能对话的模型里挑（P-034，按目录能力声明）。优先后台标记的 auto_naming；
 * 它只在用户可见目录里才拿得到，不可见时退到最便宜的模型，否则新对话永远拿不到模型标题。
 */
export function pickNamingModelKey(models: ChatModel[]): string | null {
  const capable = models.filter(isChatCapable);
  const flagged = capable.find((model) => model.autoNaming);
  if (flagged) return flagged.key;
  let cheapest: ChatModel | null = null;
  for (const model of capable) {
    if (!cheapest || namingCost(model) < namingCost(cheapest)) cheapest = model;
  }
  return cheapest?.key ?? null;
}

async function autoNamingModelKey(): Promise<string | null> {
  const { loadModels } = useModelStore.getState();
  let { models } = useModelStore.getState();
  if (models.length === 0) {
    await loadModels().catch(() => undefined);
    models = useModelStore.getState().models;
  }
  const key = pickNamingModelKey(models);
  if (!key) logger.warn("thread title generation skipped: model catalog is empty");
  return key;
}

export async function generateThreadTitleFromFirstMessage(
  firstUserMessage: string,
  threadId: string,
): Promise<string | null> {
  const question = firstUserMessage.trim();
  if (!question) return null;
  try {
    const modelKey = await autoNamingModelKey();
    if (!modelKey) return null;
    const response = await sidecarPostJson<{ title?: string }>(
      "/api/v1/agent/thread-title/generate",
      {
        first_user_message: question,
        model_key: modelKey,
        ui_locale: getLocale(),
        thread_id: threadId,
      },
    );
    const raw = response.title || "";
    const title = normalizeGeneratedThreadTitle(raw);
    // 超过上限多半是模型把问题当任务回答了（P-035）：不截半句，返回 null 让调用方保留首句兜底标题。
    const untruncated = normalizeGeneratedThreadTitle(raw, UNLIMITED_TITLE_LIMITS);
    if (title !== untruncated) {
      logger.warn("generated thread title exceeds limits; keep fallback title");
      return null;
    }
    return title || null;
  } catch (error) {
    logger.warn("thread title generation failed:", error);
    return null;
  }
}
