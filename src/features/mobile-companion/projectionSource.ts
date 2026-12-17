/**
 * 手机投影由谁算（齐5）：缺省窗口自己算、自己推（`ts`）；界面偏好 `mobile.projection_source = host`
 * 时改由宿主投影（与纯终端同一套 `business::view`），窗口只把投影输入经 `mobile_bridge_input` 交给宿主。
 * 改偏好后重开窗口即生效，不必重装。
 *
 * 12-09 缺省改回 `ts`：宿主投影每 200ms 把所有已载入对话的全部段落整份经 invoke 送给宿主，
 * 长对话多时单份很大；Internal 三次手机连上 7～9 秒后 WebView2 浏览器进程退出。改成增量输入前不作缺省。
 *
 * 读偏好失败按 `ts` 处理：拿不准时走老路，不会两边都不推。没装桥（单测）时缓存为空，也走老路。
 */
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";

export const PROJECTION_SOURCE_KEY = "mobile.projection_source";
export const PROJECTION_SOURCE = { HOST: "host", TS: "ts" } as const;
export type ProjectionSource = (typeof PROJECTION_SOURCE)[keyof typeof PROJECTION_SOURCE];

let cached: ProjectionSource | null = null;

function parse(raw: unknown): ProjectionSource {
  return raw === PROJECTION_SOURCE.HOST ? PROJECTION_SOURCE.HOST : PROJECTION_SOURCE.TS;
}

/** 装桥时读一次偏好；没写过按 `ts`。 */
export async function loadProjectionSource(): Promise<ProjectionSource> {
  try {
    cached = parse(await invokeCmd(CMD.UI_PREF_GET, { key: PROJECTION_SOURCE_KEY }));
  } catch (error: unknown) {
    logger.warn("[mobile] projection source pref failed; using the window projection", error);
    cached = PROJECTION_SOURCE.TS;
  }
  return cached;
}

/** 当前是否由宿主投影。 */
export function hostProjection(): boolean {
  return cached === PROJECTION_SOURCE.HOST;
}

/** 测试用：直接设定（`null` 回到未装桥）。 */
export function setProjectionSourceForTest(source: ProjectionSource | null): void {
  cached = source;
}
