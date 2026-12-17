/** 派发白名单界面的文案拼装：还剩多久、读写失败的原因。 */
import type { TFunction } from "i18next";
import { allowlistFailureOf } from "./allowlistLogic";
import type { RemainingTerm } from "./allowlistTerm";
import { ALLOWLIST_FAILURE, ALLOWLIST_REMAINING } from "./constants";
import { ALLOWLIST_FAILURE_KEY, ALLOWLIST_KEY, ALLOWLIST_REMAINING_KEY } from "./uiConstants";

/** 「不限期」「剩 6 天」「今天到期」「已到期」「已离开企业」。 */
export function remainingTermText(term: RemainingTerm, t: TFunction<"pages">): string {
  if (term.kind === ALLOWLIST_REMAINING.days) {
    return t(ALLOWLIST_REMAINING_KEY[term.kind], { count: term.days });
  }
  return t(ALLOWLIST_REMAINING_KEY[term.kind]);
}

/** 名额已满的提示；`maxActive` 取名单里宿主给的上限。 */
export function allowlistFullText(maxActive: number, t: TFunction<"pages">): string {
  return t(ALLOWLIST_KEY.full, { count: maxActive });
}

/**
 * 一次读写失败给人看的原因。名额已满时带上上限人数；名单还没读到（`maxActive` 为 null）时
 * 用不带人数的那一句。
 */
export function allowlistFailureText(
  error: unknown,
  maxActive: number | null,
  t: TFunction<"pages">,
): string {
  const failure = allowlistFailureOf(error);
  if (failure === ALLOWLIST_FAILURE.full && maxActive !== null) {
    return allowlistFullText(maxActive, t);
  }
  return t(ALLOWLIST_FAILURE_KEY[failure]);
}
