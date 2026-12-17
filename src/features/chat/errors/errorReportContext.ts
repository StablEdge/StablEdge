import { getAppVersionInfo, type AppVersionInfo } from "../../../api/appInfo";
import type { ErrorReportAppFields } from "./errorReport";

export type ErrorReportAppContext = ErrorReportAppFields;

const OS_PART_SEPARATOR = " ";

let cached: ErrorReportAppContext | null = null;
let inflight: Promise<ErrorReportAppContext> | null = null;

/** 宿主版本信息 → 报告字段；缺的字段（老宿主 / 取不到）留空，报告里不出现该行。 */
export function toErrorReportAppContext(info: AppVersionInfo): ErrorReportAppContext {
  const os = [info.os_name, info.os_version].filter(Boolean).join(OS_PART_SEPARATOR);
  return {
    appVersion: info.version,
    platform: info.platform,
    product: info.product_name || undefined,
    channel: info.channel ?? undefined,
    os: os || undefined,
    arch: info.arch || undefined,
  };
}

/** 已取到的应用版本 / 环境信息；还没取到时为空对象，建条不为它等待。 */
export function cachedErrorReportAppContext(): ErrorReportAppContext {
  return cached ?? {};
}

/** 取一次应用版本信息并缓存（同一进程内不会变）；失败不缓存，下次再取。 */
export function loadErrorReportAppContext(): Promise<ErrorReportAppContext> {
  if (cached) return Promise.resolve(cached);
  inflight ??= getAppVersionInfo()
    .then((info) => {
      cached = toErrorReportAppContext(info);
      return cached;
    })
    .catch(() => {
      inflight = null;
      return {};
    });
  return inflight;
}

export function resetErrorReportAppContextForTest(): void {
  cached = null;
  inflight = null;
}
