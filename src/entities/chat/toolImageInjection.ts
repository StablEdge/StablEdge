/**
 * 产图工具（截图 / view_image / 生图）的附图决定：sidecar 随 `tool_result_reminder` 帧发出，
 * 前端存进该工具结果段的 metadata，下一轮作为 tool 历史项的 `additional_kwargs` 交回，
 * sidecar 据此从当时的图片缓存重建附图消息（不重读文件），前缀与轮内逐字节一致。
 * `paths` 为空表示当时没附图，回放也不附。
 */

/** 帧字段名，也是 tool 历史项 `additional_kwargs` 的键（与 sidecar `IMAGE_INJECTION_META_KEY` 一致）。 */
export const TOOL_IMAGE_INJECTION_FIELD = "image_injection";
/** 工具结果段 metadata 里的键。 */
export const TOOL_IMAGE_INJECTION_METADATA_KEY = "imageInjection";

export interface ToolImageInjection {
  text: string;
  paths: string[];
}

/** 外部数据缩窄成附图决定；形状不对视同没有（sidecar 退回按工具输出重算）。 */
export function readToolImageInjection(raw: unknown): ToolImageInjection | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { text, paths } = raw as Record<string, unknown>;
  if (typeof text !== "string" || !Array.isArray(paths)) return undefined;
  if (!paths.every((path): path is string => typeof path === "string")) return undefined;
  return { text, paths };
}

/** tool 历史项上的 `additional_kwargs`；段上没有决定时不加该键（保持旧条目形状）。 */
export function toolImageInjectionKwargs(
  metadata: Record<string, unknown> | undefined,
): { additional_kwargs: Record<string, unknown> } | Record<string, never> {
  const injection = readToolImageInjection(metadata?.[TOOL_IMAGE_INJECTION_METADATA_KEY]);
  return injection ? { additional_kwargs: { [TOOL_IMAGE_INJECTION_FIELD]: injection } } : {};
}
