import type { ThreadMemoryEntry } from "../../../generated/commands";
import { CommandError } from "../../../platform/invoke";
import { THREAD_MEMORY_ERROR_GENERIC_KEY, THREAD_MEMORY_ERROR_KEYS } from "./constants";

/** 宿主错误码 → 文案键；不认识的错误走通用提示。 */
export function threadMemoryErrorKey(error: unknown): string {
  return (
    (CommandError.is(error) && THREAD_MEMORY_ERROR_KEYS[error.code]) ||
    THREAD_MEMORY_ERROR_GENERIC_KEY
  );
}

/** 与宿主同一口径：按 Unicode 码点计字数。 */
export function threadMemoryCharCount(entries: ThreadMemoryEntry[]): number {
  return entries.reduce((sum, entry) => sum + Array.from(entry.text).length, 0);
}
