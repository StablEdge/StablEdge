import type { ModelPricing } from "../../stores/modelStore";

export interface PriceLine {
  /** chat 命名空间下的文案键。 */
  labelKey: string;
  amount: string;
}

/**
 * 把 model-hub 的五档单价拍成可渲染的行：输入/输出常显，其余三档细分归到悬停。
 *
 * 缺失或 null 的档**不出行**，不能退化成 `Number(null) === 0` 打出「0 / 1M」——
 * 那会把"这个模型没有这档计费"和"这档免费"画成同一个东西。
 */
export function pricingLines(pricing: ModelPricing | undefined): {
  headline: PriceLine[];
  extra: PriceLine[];
} {
  if (!pricing) return { headline: [], extra: [] };

  const line = (labelKey: string, raw: string | null | undefined): PriceLine | null => {
    if (raw === null || raw === undefined || raw === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return { labelKey, amount: `${value} ${pricing.currency} / 1M` };
  };

  const collect = (candidates: Array<PriceLine | null>): PriceLine[] =>
    candidates.filter((entry): entry is PriceLine => entry !== null);

  return {
    headline: collect([
      line("model.inputPrice", pricing.price_per_million_input_tokens),
      line("model.outputPrice", pricing.price_per_million_output_tokens),
    ]),
    extra: collect([
      line("model.thoughtsPrice", pricing.price_per_million_thoughts_tokens),
      line("model.cacheWritePrice", pricing.price_per_million_cache_creation_input_tokens),
      line("model.cacheReadPrice", pricing.price_per_million_cache_read_input_tokens),
    ]),
  };
}

export function formatProviderName(name: string): string {
  if (!name) return "";
  return name
    .replace(/(\d)-(\d)/g, "$1.$2")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/**
 * 上下文窗口词元数的紧凑展示。全应用（对话模型选择器、Me 模型配置）只用这一个函数。
 * 能被 1024 整除、又不是整千的按 1024 进位（131072 → 128K、32768 → 32K、1048576 → 1M），
 * 其余按 1000 进位（1000000 → 1M、64000 → 64K、128000 → 128K）。128000 也能被 1024 整除，
 * 所以整千优先，不然会显示成 125K。这样不会出现 977K、131K 这种和官网对不上的写法。
 */
export function formatContextWindow(tokens: number | null | undefined): string | null {
  if (!tokens || tokens <= 0) return null;
  const step = tokens % 1024 === 0 && tokens % 1000 !== 0 ? 1024 : 1000;
  // 按 K 会四舍五入成「1000K」的归到 M。
  if (Math.round(tokens / step) >= 1000) return `${Number((tokens / (step * step)).toFixed(1))}M`;
  return `${Math.round(tokens / step)}K`;
}
