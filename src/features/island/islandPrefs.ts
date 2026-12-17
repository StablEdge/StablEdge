/**
 * 岛（桌面球）偏好：经 `useUiPreferences` 持久化到宿主 `ui_pref`。
 *
 * - `island.workspaceUuid`：岛自己的工作目录（已登记为项目的 uuid）。首次进岛时选目录登记，
 *   可在设置页更换。缺失 / 已被删除 → 进岛前先弹目录选择。
 * - `island.threadId`：当前的「岛对话」。进岛回到它；胶囊头部的切换器 / 「新对话」换一条时回写。
 *   对话不存在（被删 / 未持久化）时重新建一条并回写。
 * - `island.threadIds`：岛里建过的对话 id（JSON 字符串数组），即岛对话的来源标记——岛对话与
 *   主窗口共用 `chatStore.threads`，存储层没有岛标记，切换器只列这里登记过的。旧版本只有
 *   `island.threadId`，读取时并入，等于首次升级时把它种进来（见 `islandRoster.ts`）。
 * - `island.anchor`：小球右下角的物理像素坐标（JSON `{x,y}`），下次进岛落回原位；显示器
 *   变化由宿主夹紧到工作区内。
 * - `island.size`：岛尺寸档位（小球与胶囊同档放大），进岛时随 `window_set_form` 下发。
 * - `island.browserMode`：岛里 agent 浏览器工具的可用表面。**宿主也读这个键**
 *   （`agent_browser/island_mode.rs`）：agent 的浏览器动作从 sidecar 进来，拿不到渲染
 *   进程状态，门禁只能落在宿主侧。键名两边必须一致。
 *
 * - `island.autoCollapse`：胶囊失焦后自动收回小球（默认开）。岛对话在流式输出中也收：
 *   失焦只发生在用户主动去点别的地方时；要盯着输出就把胶囊固定起来（固定是本次进岛的
 *   一次性状态，不落偏好，见 `islandAutoCollapse.ts`）。
 */
import type { IslandSize, PhysicalPoint } from "../../generated/commands";

export const PREF_KEY_ISLAND_WORKSPACE = "island.workspaceUuid";
export const PREF_KEY_ISLAND_THREAD = "island.threadId";
export const PREF_KEY_ISLAND_THREADS = "island.threadIds";
export const PREF_KEY_ISLAND_ANCHOR = "island.anchor";
export const PREF_KEY_ISLAND_SIZE = "island.size";
export const PREF_KEY_ISLAND_BROWSER_MODE = "island.browserMode";
export const PREF_KEY_ISLAND_AUTO_COLLAPSE = "island.autoCollapse";

/** 偏好值只存字符串；只有显式关闭才算关，缺省 / 损坏都按默认开。 */
export const ISLAND_AUTO_COLLAPSE_OFF = "false";
export const ISLAND_AUTO_COLLAPSE_ON = "true";

export function parseIslandAutoCollapse(raw: string | undefined): boolean {
  return raw !== ISLAND_AUTO_COLLAPSE_OFF;
}

/** 岛尺寸档位。 */
export const ISLAND_SIZE_NAMES = ["small", "medium", "large"] as const;
export type IslandSizeName = (typeof ISLAND_SIZE_NAMES)[number];
export const DEFAULT_ISLAND_SIZE: IslandSizeName = "medium";

/** 岛浏览器工具模式；值必须与 `agent_browser/island_mode.rs` 的解析一致。 */
export const ISLAND_BROWSER_MODES = ["hybrid", "userOnly"] as const;
export type IslandBrowserMode = (typeof ISLAND_BROWSER_MODES)[number];
export const DEFAULT_ISLAND_BROWSER_MODE: IslandBrowserMode = "hybrid";

/**
 * 各档位的具体尺寸（逻辑像素）。
 *
 * `ball` 是球体本体直径，`orb` 是小球窗口边长——保持 ≥ 2 × `ball`，球外一圈留给状态环和状态点
 *（宿主侧同一约定见 `window_form::ORB_SIZE`；12-09 起外圈呼吸光晕已去掉，比例不变）。
 */
export const ISLAND_SIZE_METRICS: Record<
  IslandSizeName,
  { ball: number; orb: number; capsuleWidth: number; capsuleHeight: number }
> = {
  small: { ball: 40, orb: 88, capsuleWidth: 400, capsuleHeight: 600 },
  medium: { ball: 52, orb: 112, capsuleWidth: 460, capsuleHeight: 680 },
  large: { ball: 64, orb: 138, capsuleWidth: 520, capsuleHeight: 760 },
};

export interface IslandPrefs {
  workspaceUuid: string | null;
  threadId: string | null;
  anchor: PhysicalPoint | null;
  size: IslandSizeName;
  browserMode: IslandBrowserMode;
}

export function parseIslandAnchor(raw: string | undefined): PhysicalPoint | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      Number.isFinite((parsed as { x?: unknown }).x) &&
      Number.isFinite((parsed as { y?: unknown }).y)
    ) {
      const { x, y } = parsed as { x: number; y: number };
      return { x: Math.round(x), y: Math.round(y) };
    }
  } catch {
    // 损坏的偏好当作没有：宿主会落回默认位置。
  }
  return null;
}

/**
 * 岛对话 id 列表：损坏 / 缺省按空表；`current`（旧版的单值偏好）不在表里时并到最前面。
 */
export function parseIslandThreadIds(raw: string | undefined, current: string | null): string[] {
  let ids: string[] = [];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        ids = parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
      }
    } catch {
      // 损坏的偏好当作空表：至少还有 `current`。
    }
  }
  const unique = [...new Set(ids)];
  return current && !unique.includes(current) ? [current, ...unique] : unique;
}

export function serializeIslandThreadIds(ids: readonly string[]): string {
  return JSON.stringify([...new Set(ids)]);
}

export function serializeIslandAnchor(anchor: PhysicalPoint): string {
  return JSON.stringify({ x: anchor.x, y: anchor.y });
}

export function parseIslandSizeName(raw: string | undefined): IslandSizeName {
  return ISLAND_SIZE_NAMES.find((name) => name === raw) ?? DEFAULT_ISLAND_SIZE;
}

export function parseIslandBrowserMode(raw: string | undefined): IslandBrowserMode {
  return ISLAND_BROWSER_MODES.find((mode) => mode === raw) ?? DEFAULT_ISLAND_BROWSER_MODE;
}

/** 档位 → 下发给宿主的窗口尺寸（球体直径只有 CSS 用得上，不进 IPC）。 */
export function islandSizeSpec(name: IslandSizeName): IslandSize {
  const { orb, capsuleWidth, capsuleHeight } = ISLAND_SIZE_METRICS[name];
  return { orb, capsuleWidth, capsuleHeight };
}

export function readIslandPrefs(values: Record<string, string | undefined>): IslandPrefs {
  return {
    workspaceUuid: values[PREF_KEY_ISLAND_WORKSPACE] || null,
    threadId: values[PREF_KEY_ISLAND_THREAD] || null,
    anchor: parseIslandAnchor(values[PREF_KEY_ISLAND_ANCHOR]),
    size: parseIslandSizeName(values[PREF_KEY_ISLAND_SIZE]),
    browserMode: parseIslandBrowserMode(values[PREF_KEY_ISLAND_BROWSER_MODE]),
  };
}
