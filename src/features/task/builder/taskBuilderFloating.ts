/**
 * AI 搭建面板浮动模式的几何与持久化校验（纯函数）。
 *
 * 浮动面板是视口坐标的常驻窗口（`FloatingWindowShell`），位置 / 尺寸跨会话持久化：
 * - 位置为 `null` 表示还没摆过，按视口右上角给默认位；
 * - 读回持久化值时逐字段校验（坏值丢弃回默认），再按当前视口夹紧，
 *   避免上次在大屏上摆的位置到小窗口里跑出可视区。
 */
import {
  clampFloatingWindowRect,
  type FloatingWindowBounds,
  type FloatingWindowInsets,
  type FloatingWindowPoint,
  type FloatingWindowSize,
} from "../../../shared/ui/overlay";
import { TASK_BUILDER_FLOATING, TASK_BUILDER_PANEL } from "../constants";

export const TASK_BUILDER_FLOATING_INSETS: Readonly<FloatingWindowInsets> = {
  top: TASK_BUILDER_FLOATING.titlebarInset,
  right: 0,
  bottom: 0,
  left: 0,
};

export const TASK_BUILDER_FLOATING_MIN_SIZE: Readonly<FloatingWindowSize> = {
  width: TASK_BUILDER_PANEL.minWidth,
  height: TASK_BUILDER_PANEL.minHeight,
};

export const TASK_BUILDER_FLOATING_DEFAULT_SIZE: Readonly<FloatingWindowSize> = {
  width: TASK_BUILDER_PANEL.defaultWidth,
  height: TASK_BUILDER_PANEL.defaultHeight,
};

/** 浮动面板的夹紧边界：视口减去标题栏，不小于最小尺寸。 */
export function taskBuilderFloatingBounds(viewport: FloatingWindowSize): FloatingWindowBounds {
  return {
    viewport,
    insets: TASK_BUILDER_FLOATING_INSETS,
    minSize: TASK_BUILDER_FLOATING_MIN_SIZE,
  };
}

/** 首次浮出的位置：视口右上，标题栏下方。 */
export function defaultTaskBuilderFloatingPosition(
  viewport: FloatingWindowSize,
  size: FloatingWindowSize,
): FloatingWindowPoint {
  const margin = TASK_BUILDER_FLOATING.edgeMargin;
  return clampFloatingWindowRect(
    {
      position: {
        x: viewport.width - size.width - margin,
        y: TASK_BUILDER_FLOATING.titlebarInset + margin,
      },
      size,
    },
    taskBuilderFloatingBounds(viewport),
  ).position;
}

/** 实际显示的矩形：没摆过的取默认位，再整体按视口夹紧。 */
export function resolveTaskBuilderFloatingRect(
  position: FloatingWindowPoint | null,
  size: FloatingWindowSize,
  viewport: FloatingWindowSize,
): { position: FloatingWindowPoint; size: FloatingWindowSize } {
  const bounds = taskBuilderFloatingBounds(viewport);
  const clampedSize = clampFloatingWindowRect({ position: { x: 0, y: 0 }, size }, bounds).size;
  return clampFloatingWindowRect(
    {
      position: position ?? defaultTaskBuilderFloatingPosition(viewport, clampedSize),
      size: clampedSize,
    },
    bounds,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function readFloatingPoint(value: unknown): FloatingWindowPoint | null {
  const record = asRecord(value);
  if (!record || !finite(record.x) || !finite(record.y)) return null;
  return { x: record.x, y: record.y };
}

export function readFloatingSize(value: unknown): FloatingWindowSize | null {
  const record = asRecord(value);
  if (!record || !finite(record.width) || !finite(record.height)) return null;
  if (record.width <= 0 || record.height <= 0) return null;
  return { width: record.width, height: record.height };
}

/**
 * 持久化读回的浮动面板几何：坏值回默认，位置按当前视口夹紧。
 *
 * 尺寸只保底到最小值、不按视口缩：启动时窗口偏小不该把用户调好的尺寸永久改小，
 * 显示时 `FloatingWindowShell` 会再按视口夹一次（只夹显示、不回写）。
 * 位置缺失仍返回 `null`，交给显示时按视口取默认位。
 */
export function restoreTaskBuilderFloating(
  persisted: unknown,
  viewport: FloatingWindowSize,
): { floatingPosition: FloatingWindowPoint | null; floatingSize: FloatingWindowSize } {
  const record = asRecord(persisted);
  const stored = readFloatingSize(record?.floatingSize) ?? TASK_BUILDER_FLOATING_DEFAULT_SIZE;
  const floatingSize = {
    width: Math.max(TASK_BUILDER_FLOATING_MIN_SIZE.width, stored.width),
    height: Math.max(TASK_BUILDER_FLOATING_MIN_SIZE.height, stored.height),
  };
  const position = readFloatingPoint(record?.floatingPosition);
  return {
    floatingPosition: position
      ? resolveTaskBuilderFloatingRect(position, floatingSize, viewport).position
      : null,
    floatingSize,
  };
}
