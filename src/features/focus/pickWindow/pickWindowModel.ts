/**
 * 专注选择小窗的纯函数：把图形版的候选换成宿主要的 `PickedTarget`、把初始选择对回当前候选。
 */
import type { TFunction } from "i18next";
import type { FocusRegions, PickedTarget, PickInitial } from "../../../generated/commands";
import { normalizeRegions } from "../focusRegions";
import { isExcludedWindow, processLabel, type FocusCandidate } from "../focusTargets";

export type { PickedTarget, PickInitial };

/** 小窗里能选的两类（终端在 TUI 里选，文件不在这里选）。 */
export const PICK_WINDOW_KINDS = ["display", "window"] as const;

/** 目标给人看的名字（交给宿主转给终端版显示）。`t` 须是 chat 命名空间的。 */
export function pickedLabel(candidate: FocusCandidate, t: TFunction): string {
  if (candidate.kind === "display") {
    return t("focus.pickWindow.displayLabel", {
      index: candidate.info.index + 1,
      width: candidate.info.width,
      height: candidate.info.height,
    });
  }
  return t("focus.pickWindow.windowLabel", {
    app: processLabel(candidate.info.process_name),
    title: candidate.info.title,
  });
}

export function toPickedTarget(candidate: FocusCandidate, t: TFunction): PickedTarget {
  return {
    key: candidate.key,
    target: candidate.target,
    label: pickedLabel(candidate, t),
    minimized: candidate.kind === "window" && candidate.info.minimized,
  };
}

/**
 * 初始选择里还能在当前候选中找到的那些（按 key；窗口句柄只在本次开机有效，关掉的就不认了），
 * 排除的窗口（按进程或按句柄）也不认。
 */
export function initialCandidates(
  initial: PickInitial | null,
  candidates: FocusCandidate[],
  excludePids: readonly number[],
  excludeHwnds: readonly number[],
): FocusCandidate[] {
  if (!initial) return [];
  const keys = new Set(initial.targets.map((target) => target.key));
  return candidates.filter(
    (c) => keys.has(c.key) && !isExcludedWindow(c, excludePids, excludeHwnds),
  );
}

/** 初始的屏蔽与裁切（去掉空壳）。 */
export function initialRegions(initial: PickInitial | null): Record<string, FocusRegions> {
  return keepRegions(initial?.regions ?? {}, null);
}

/** 只留 `keys` 里目标的设置（`null` = 全留），空设置去掉。 */
export function keepRegions(
  regions: Partial<Record<string, FocusRegions>>,
  keys: ReadonlySet<string> | null,
): Record<string, FocusRegions> {
  const kept: Record<string, FocusRegions> = {};
  for (const [key, value] of Object.entries(regions)) {
    if (keys && !keys.has(key)) continue;
    const normalized = normalizeRegions(value);
    if (normalized) kept[key] = normalized;
  }
  return kept;
}
