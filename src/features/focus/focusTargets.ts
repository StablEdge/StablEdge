/**
 * 专注目标的纯函数：给目标一个稳定的 key、给人看的名字。
 */
import type {
  DisplayInfo,
  FocusPortalPicked,
  FocusTarget,
  WindowInfo,
} from "../../generated/commands";

export type { DisplayInfo, FocusPortalPicked, FocusTarget, WindowInfo };

/**
 * 列表里的一项：窗口或显示器，连同取帧用的 `target`。
 * 系统弹框选的画面（`target.kind === "portal"`）也按屏或窗归类，`info` 里只有尺寸，
 * 其余是占位（系统不告诉应用标题、进程和序号）。
 */
export type FocusCandidate =
  | { key: string; target: FocusTarget; kind: "window"; info: WindowInfo }
  | { key: string; target: FocusTarget; kind: "display"; info: DisplayInfo };

export function targetKey(target: FocusTarget): string {
  switch (target.kind) {
    case "window":
      return `window:${target.hwnd}`;
    case "display":
      return `display:${target.index}`;
    case "portal":
      return `portal:${target.id}`;
  }
}

export function windowCandidate(info: WindowInfo): FocusCandidate {
  const target: FocusTarget = { kind: "window", hwnd: info.hwnd };
  return { key: targetKey(target), target, kind: "window", info };
}

export function displayCandidate(info: DisplayInfo): FocusCandidate {
  const target: FocusTarget = { kind: "display", index: info.index };
  return { key: targetKey(target), target, kind: "display", info };
}

/** 系统弹框选到的一路画面。 */
export function portalCandidate(picked: FocusPortalPicked): FocusCandidate {
  const { target } = picked;
  const width = picked.width ?? 0;
  const height = picked.height ?? 0;
  const key = targetKey(target);
  if (picked.kind === "monitor") {
    const info = { index: -1, x: 0, y: 0, width, height, scale_factor: 1, primary: false };
    return { key, target, kind: "display", info };
  }
  const info = { hwnd: 0, title: "", process_name: "", pid: 0, width, height, minimized: false };
  return { key, target, kind: "window", info };
}

export function isPortalCandidate(candidate: FocusCandidate): boolean {
  return candidate.target.kind === "portal";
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
  // 系统弹框选的不在列表里；开始盯梢时宿主凭记住的选择重开，重开不了再报。
  if (isPortalCandidate(saved)) return { status: "ok", candidate: saved };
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

/**
 * 选择弹窗要不要显示「没有可以锁定的窗口」那句：显示器、窗口一个没列出来、也没有终端可选时显示。
 * 盯不了画面的机器由「用不了」的说明交代原因，系统弹框方式由选择按钮代替，都不走这里。
 */
export function showNoCandidatesNote(candidateCount: number, terminalCount: number): boolean {
  return candidateCount === 0 && terminalCount === 0;
}

/** 区域占画面的百分比（0–100，取整）；总格数为 0 时视作 0。 */
export function changedPercent(changedCells: number, totalCells: number): number {
  if (totalCells <= 0) return 0;
  return Math.min(100, Math.round((changedCells / totalCells) * 100));
}
