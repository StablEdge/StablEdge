/** 保存注释后的提示文案：结果 → i18n key，写进了对话且拿得到标题时写明加到了哪个对话。 */
import type { SaveOutcome, SaveResult } from "./useSaveAnnotation";

export const FEEDBACK_KEY: Record<SaveOutcome, string> = {
  added: "htmlAnnotate.added",
  addedNoShot: "htmlAnnotate.shotSkipped",
  addedShotLimit: "htmlAnnotate.shotBudgetReached",
  addedShotTooLarge: "htmlAnnotate.shotTooLarge",
  openedNewChat: "htmlAnnotate.openedNewChat",
  noTarget: "htmlAnnotate.noTarget",
  limitReached: "htmlAnnotate.limitReached",
  failed: "htmlAnnotate.failed",
};
/** 写进了对话的结果：拿得到目标对话标题时写明「已加到「××」对话」。 */
const FEEDBACK_KEY_WITH_TITLE: Partial<Record<SaveOutcome, string>> = {
  added: "htmlAnnotate.addedTo",
  addedNoShot: "htmlAnnotate.shotSkippedTo",
  addedShotLimit: "htmlAnnotate.shotBudgetReachedTo",
  addedShotTooLarge: "htmlAnnotate.shotTooLargeTo",
};

export interface Feedback {
  key: string;
  title: string;
}

export function feedbackOf({ outcome, targetTitle }: SaveResult): Feedback {
  const titled = targetTitle ? FEEDBACK_KEY_WITH_TITLE[outcome] : undefined;
  return { key: titled ?? FEEDBACK_KEY[outcome], title: targetTitle };
}

const ADDED_OUTCOMES: ReadonlySet<SaveOutcome> = new Set<SaveOutcome>([
  "added",
  "addedNoShot",
  "addedShotLimit",
  "addedShotTooLarge",
  "openedNewChat",
]);

/** 注释已写进输入框（含未附截图的几种）。 */
export function isAddedOutcome(outcome: SaveOutcome): boolean {
  return ADDED_OUTCOMES.has(outcome);
}
