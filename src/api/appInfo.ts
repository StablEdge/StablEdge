import { CMD } from "../platform/commands";
import { invokeCommand } from "../platform/invoke";
import type { AppVersionInfo } from "../generated/commands";

export type { AppVersionInfo };

/** 拉取应用版本信息（当前版本 / 构建时间 / 平台），供设置→关于页展示。 */
export async function getAppVersionInfo(): Promise<AppVersionInfo> {
  return invokeCommand<AppVersionInfo>(CMD.APP_VERSION_INFO);
}

/**
 * 查询 OS 当前显示语言（BCP-47 标签，如 `"zh-CN"`）；取不到返回空串。
 *
 * 供 `src/i18n/detectLocale.ts::resolveSystemLocale` 消费——"界面语言 = 跟随
 * 系统"必须是对 OS 的真实查询，而不是信任 WebView `navigator.language`。
 */
export async function getSystemLocale(): Promise<string> {
  return invokeCommand<string>(CMD.APP_GET_SYSTEM_LOCALE);
}
