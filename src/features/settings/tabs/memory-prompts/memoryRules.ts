import type { MemoryDeepUsage, MemoryKind } from "../../../../generated/commands";
import {
  MEMORY_DEEP_MAX_CHARS,
  MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
  MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
  MEMORY_EXPERIENCE_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
} from "../../../../generated/memoryProtocol";
import type { TextLimit } from "../../../../shared/ui/textLimit";

/** 与 Rust `chars().count()` 一致：按 Unicode 码点计数。 */
export function charCount(text: string): number {
  return [...text].length;
}

/** 标签输入：中英文逗号分隔，去空白与重复（大小写由宿主统一转小写）。 */
export function parseTags(input: string): string[] {
  return [
    ...new Set(
      input
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

/** 本地校验未通过时的提示；参数与宿主错误提示共用。 */
export const REJECTION_PARAMS = {
  deepMax: MEMORY_DEEP_MAX_CHARS,
  entriesMax: MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE,
  totalMax: MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE,
  experienceMax: MEMORY_EXPERIENCE_MAX_CHARS,
  titleMax: MEMORY_TITLE_MAX_CHARS,
};

export interface DeepBudget {
  entries: number;
  chars: number;
}

export const EMPTY_BUDGET: DeepBudget = { entries: 0, chars: 0 };

/** `user` 或工作区 uuid，与设置页分组键一致。 */
export function usageKey(usage: Pick<MemoryDeepUsage, "scope" | "workspaceUuid">): string {
  return usage.scope === "user" ? "user" : (usage.workspaceUuid ?? "");
}

export type MemoryRejection = "deepTooLong" | "deepBudget" | "experienceTooLong" | "titleTooLong";

/**
 * 提交前的本地校验，规则与宿主一致（宿主仍会再校验一次）。
 * `budget` 是目标范围除这条之外已有的深刻记忆用量。
 */
export function rejectMemory(
  kind: MemoryKind,
  text: string,
  title: string,
  budget: DeepBudget,
): MemoryRejection | null {
  const chars = charCount(text.trim());
  if (kind === "deep") {
    if (chars > MEMORY_DEEP_MAX_CHARS) return "deepTooLong";
    if (
      budget.entries + 1 > MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE ||
      budget.chars + chars > MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE
    ) {
      return "deepBudget";
    }
    return null;
  }
  if (chars > MEMORY_EXPERIENCE_MAX_CHARS) return "experienceTooLong";
  if (charCount(title.trim()) > MEMORY_TITLE_MAX_CHARS) return "titleTooLong";
  return null;
}

/** 正文框自动长高的行数范围（新增与编辑共用）。 */
export const MEMORY_TEXT_ROWS = { min: 2, max: 12 } as const;

/** 正文字数上限（按码点，与宿主一致），供多行框下方与展开弹窗计数。 */
export function memoryTextLimit(kind: MemoryKind): TextLimit {
  return {
    max: kind === "deep" ? MEMORY_DEEP_MAX_CHARS : MEMORY_EXPERIENCE_MAX_CHARS,
    unit: "chars",
  };
}

export function budgetFull(budget: DeepBudget): boolean {
  return (
    budget.entries >= MEMORY_DEEP_MAX_ENTRIES_PER_SCOPE ||
    budget.chars >= MEMORY_DEEP_MAX_TOTAL_CHARS_PER_SCOPE
  );
}

const LEADING_MARKERS = /^(?:[#>]+\s*|- \[[ xX]\] |[-*+] |\d+(?:\. |\) |、))/;
const MARKER_ONLY = /^[-*+>#=_]*$/;
const SENTENCE_END = /[。！？!?]|\.(?= )/;

/** 降级时预填的标题：正文第一行的第一句，去掉行首 Markdown 标记，最多 30 字（同宿主迁移规则）。 */
export function deriveMemoryTitle(text: string): string {
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    for (let previous = ""; previous !== line; ) {
      previous = line;
      line = line.replace(LEADING_MARKERS, "").trimStart();
    }
    if (MARKER_ONLY.test(line)) continue;
    line = line.replace(/\*\*|__|`/g, "");
    const end = line.search(SENTENCE_END);
    const sentence = (end >= 0 ? line.slice(0, end) : line).trim();
    return [...sentence].slice(0, MEMORY_TITLE_MAX_CHARS).join("").trim();
  }
  return "";
}
