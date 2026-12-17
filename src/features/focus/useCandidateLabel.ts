import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { FocusCandidate } from "./focusTargets";

/** 目标的名字：窗口用标题，显示器用序号。`t` 须是 chat 命名空间的。 */
export function candidateLabel(candidate: FocusCandidate, t: TFunction): string {
  return candidate.kind === "window"
    ? candidate.info.title
    : t("focus.picker.displayName", { index: candidate.info.index + 1 });
}

export function useCandidateLabel(): (candidate: FocusCandidate) => string {
  const { t } = useTranslation("chat");
  return (candidate) => candidateLabel(candidate, t);
}
