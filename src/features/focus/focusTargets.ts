/**
 * 专注目标的纯函数：给目标一个稳定的 key、给人看的名字。
 */
import type { DisplayInfo, FocusTarget, WindowInfo } from "../../generated/commands";

export type { DisplayInfo, FocusTarget, WindowInfo };

/** 列表里的一项：窗口或显示器，连同取帧用的 `target`。 */
export type FocusCandidate =
  | { key: string; target: FocusTarget; kind: "window"; info: WindowInfo }
  | { key: string; target: FocusTarget; kind: "display"; info: DisplayInfo };

export function targetKey(target: FocusTarget): string {
  return target.kind === "window" ? `window:${target.hwnd}` : `display:${target.index}`;
}

export function windowCandidate(info: WindowInfo): FocusCandidate {
  const target: FocusTarget = { kind: "window", hwnd: info.hwnd };
  return { key: targetKey(target), target, kind: "window", info };
}

export function displayCandidate(info: DisplayInfo): FocusCandidate {
  const target: FocusTarget = { kind: "display", index: info.index };
  return { key: targetKey(target), target, kind: "display", info };
}

/**
 * 这一项是不是不让选的窗口（终端版自己的窗口）：所属进程在 `excludePids` 里，或窗口句柄在
 * `excludeHwnds` 里（同进程的其他窗口照常可选）。显示器永远不排除。
 */
export function isExcludedWindow(
  candidate: FocusCandidate,
  excludePids: readonly number[],
  excludeHwnds: readonly number[],
): boolean {
  return (
    candidate.kind === "window" &&
    (excludePids.includes(candidate.info.pid) || excludeHwnds.includes(candidate.info.hwnd))
  );
}

/** 保存的画面现在还找不找得到：`app_lost` = 那个应用一个窗口都没了；`frame_lost` = 应用还开着（或显示器拔了），但不是原来那块画面。 */
export type TargetStatus = "ok" | "app_lost" | "frame_lost";

/**
 * 在当前候选里找回保存的画面。窗口句柄重开应用就变：同句柄同进程原样认，句柄变了按
 * 同进程同标题认回；都不中时 `candidate` 原样返回。
 */
export function resolveTarget(
  saved: FocusCandidate,
  candidates: FocusCandidate[],
): { status: TargetStatus; candidate: FocusCandidate } {
  if (saved.kind === "display") {
    const found = candidates.find((c) => c.key === saved.key);
    return found ? { status: "ok", candidate: found } : { status: "frame_lost", candidate: saved };
  }
  const sameApp = candidates.filter(
    (c) => c.kind === "window" && c.info.process_name === saved.info.process_name,
  );
  const found =
    sameApp.find((c) => c.key === saved.key) ??
    sameApp.find((c) => c.kind === "window" && c.info.title === saved.info.title);
  if (found) return { status: "ok", candidate: found };
  return { status: sameApp.length > 0 ? "frame_lost" : "app_lost", candidate: saved };
}

/**
 * 把一组保存的画面对到当前候选上：认回的换成新句柄（裁切蒙版跟着换 key），标题变了也更新；
 * 找不到的原样留着，卡片上显示丢失。没有任何变化时 `changed = false`。
 */
export function reconcileTargets<R>(
  targets: FocusCandidate[],
  regions: Record<string, R>,
  candidates: FocusCandidate[],
): { targets: FocusCandidate[]; regions: Record<string, R>; changed: boolean } {
  let changed = false;
  const nextRegions: Record<string, R> = {};
  const seen = new Set<string>();
  const next: FocusCandidate[] = [];
  for (const saved of targets) {
    const { candidate } = resolveTarget(saved, candidates);
    if (seen.has(candidate.key)) {
      changed = true;
      continue;
    }
    seen.add(candidate.key);
    const renamed =
      candidate.kind === "window" &&
      saved.kind === "window" &&
      candidate.info.title !== saved.info.title;
    if (candidate.key !== saved.key || renamed) changed = true;
    next.push(candidate);
    if (saved.key in regions) nextRegions[candidate.key] = regions[saved.key];
  }
  return changed ? { targets: next, regions: nextRegions, changed } : { targets, regions, changed };
}

/** 进程名去掉 `.exe`：`WindowsTerminal.exe` → `WindowsTerminal`。 */
export function processLabel(processName: string): string {
  return processName.replace(/\.exe$/i, "");
}

/** 区域占画面的百分比（0–100，取整）；总格数为 0 时视作 0。 */
export function changedPercent(changedCells: number, totalCells: number): number {
  if (totalCells <= 0) return 0;
  return Math.min(100, Math.round((changedCells / totalCells) * 100));
}
