import type { TFunction } from "i18next";
import {
  STATUS_I18N_ARG_SEPARATOR,
  STATUS_I18N_PREFIX,
} from "../../../stores/streamHandlers/streamStatus";

const DEFAULT_STATUS_KEY = "status.thinking";

/** 带位置参数的状态 key → i18n 插值参数名（按位置对应）。 */
const STATUS_ARG_NAMES: Readonly<Record<string, readonly string[]>> = {
  "status.llmRetry": ["attempt", "maxAttempts"],
  // 还在思考就写到输出上限，降一档思考强度重发（sidecar `llm_output_continuation`，P-040c）。
  "status.llmThinkingDowngrade": ["attempt", "maxAttempts"],
  // Windows 首次在项目里运行 Skill 脚本时铺沙箱权限的进度（sidecar `skill_script_prepare_wait`）。
  "status.sandboxPreparing": ["processed"],
  // 同上，上次准备中断了（停止、关闭、断电），这次接着准备。
  "status.sandboxResuming": ["processed"],
};

/**
 * 把状态条文本翻译成当前语言。`@i18n:` 引用按 key 翻译；未知 key 回落到“思考中”；
 * 不带前缀的文本原样显示（兼容旧版 sidecar 下发的已渲染文案）。
 */
export function localizedStatus(status: string | null | undefined, t: TFunction): string {
  const fallback = t(DEFAULT_STATUS_KEY);
  if (!status) return fallback;
  if (!status.startsWith(STATUS_I18N_PREFIX)) return status;
  const [key, ...args] = status.slice(STATUS_I18N_PREFIX.length).split(STATUS_I18N_ARG_SEPARATOR);
  if (!key) return fallback;
  const values: Record<string, number> = {};
  (STATUS_ARG_NAMES[key] ?? []).forEach((name, index) => {
    values[name] = Number(args[index]) || 0;
  });
  return t(key, { ...values, defaultValue: fallback });
}
