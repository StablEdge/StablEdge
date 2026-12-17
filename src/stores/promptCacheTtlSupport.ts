/**
 * 哪些模型该露出「缓存有效期」这个选择（P-013：按目录数据，不按模型名）。
 *
 * 只看模型目录下发的 `capabilities.prompt_cache_ttls`：列出几档就给几档，空数组或没给都不显示，
 * 摆一个模型不认的开关是假控件。桌面只认 {@link PROMPT_CACHE_TTL_OPTIONS} 里有文案、能存进
 * 通用设置的档位，目录里多出来的取值先忽略。
 *
 * 注意这**只管显示**。请求侧（sidecar 的 `with_prompt_cache_ttl`）刻意不按模型过滤：
 * `auto` / `vision` 这类路由别名在客户端算不出最终路由，在那里过滤会让用户选的档位悄悄退回
 * 上游默认值。TTL 由 DAB 在真正路由到支持它的站点时才消费。
 */
import type { PromptCacheTtl } from "./promptCacheTtlStore";

/** 桌面认得的档位，也是界面上的排列顺序。 */
export const PROMPT_CACHE_TTL_OPTIONS: readonly PromptCacheTtl[] = ["1h", "5m"];

export interface PromptCacheTtlModelShape {
  promptCacheTtls?: readonly string[];
}

const isKnownTtl = (value: string): value is PromptCacheTtl =>
  (PROMPT_CACHE_TTL_OPTIONS as readonly string[]).includes(value);

/** 该模型可选的档位（按界面顺序）；不能选时是空数组。 */
export function promptCacheTtlOptions(
  model: PromptCacheTtlModelShape | null | undefined,
): PromptCacheTtl[] {
  const offered = new Set((model?.promptCacheTtls ?? []).filter(isKnownTtl));
  return PROMPT_CACHE_TTL_OPTIONS.filter((option) => offered.has(option));
}

export function supportsPromptCacheTtl(
  model: PromptCacheTtlModelShape | null | undefined,
): boolean {
  return promptCacheTtlOptions(model).length > 0;
}

/** 多个模型（例如各角色指派）可选档位的并集，按界面顺序。 */
export function promptCacheTtlOptionsOf(
  models: readonly (PromptCacheTtlModelShape | null | undefined)[],
): PromptCacheTtl[] {
  const offered = new Set(models.flatMap((model) => promptCacheTtlOptions(model)));
  return PROMPT_CACHE_TTL_OPTIONS.filter((option) => offered.has(option));
}
