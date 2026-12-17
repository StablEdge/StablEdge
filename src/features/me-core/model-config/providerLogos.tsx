/**
 * 服务商 logo 表：预设的 `logo` 键 → SVG 原文。来源登记见 `src/assets/provider-logos/SOURCES.md`。
 * 新增服务商只加一行数据；`generic` 和没登记的键用通用插头图标。
 * logo 一律单色（用户 12-13 09:36、维护者 16:36）：SVG 只当蒙版用，填充取 currentColor，
 * 平时中灰，外层带 `group` 的卡片悬停时变成正文色。彩色原图也按轮廓显示成单色。
 */
import type { CSSProperties } from "react";
import { Plug } from "../../../shared/ui/icons";
import ollamaRaw from "../../../assets/deploy-icons/ollama.svg?raw";
import llamaCppRaw from "../../../assets/deploy-icons/llamacpp.svg?raw";
import localAiRaw from "../../../assets/deploy-icons/localai.svg?raw";
import lmStudioRaw from "../../../assets/provider-logos/lmstudio.svg?raw";
import vllmRaw from "../../../assets/provider-logos/vllm-color.svg?raw";
import xinferenceRaw from "../../../assets/provider-logos/xinference-color.svg?raw";
import deepseekRaw from "../../../assets/provider-logos/deepseek-color.svg?raw";
import qwenRaw from "../../../assets/provider-logos/qwen-color.svg?raw";
import openaiRaw from "../../../assets/provider-logos/openai.svg?raw";
import anthropicRaw from "../../../assets/provider-logos/anthropic.svg?raw";
import kimiRaw from "../../../assets/provider-logos/kimi-color.svg?raw";
import zhipuRaw from "../../../assets/provider-logos/zhipu-color.svg?raw";
import doubaoRaw from "../../../assets/provider-logos/doubao-color.svg?raw";
import minimaxRaw from "../../../assets/provider-logos/minimax-color.svg?raw";
import newApiRaw from "../../../assets/provider-logos/newapi-color.svg?raw";
import openRouterRaw from "../../../assets/provider-logos/openrouter.svg?raw";

export const PROVIDER_LOGO_GENERIC = "generic";

export const PROVIDER_LOGOS: Readonly<Record<string, string>> = {
  ollama: ollamaRaw,
  lmstudio: lmStudioRaw,
  "vllm-color": vllmRaw,
  llamacpp: llamaCppRaw,
  "xinference-color": xinferenceRaw,
  localai: localAiRaw,
  "deepseek-color": deepseekRaw,
  "qwen-color": qwenRaw,
  openai: openaiRaw,
  anthropic: anthropicRaw,
  "kimi-color": kimiRaw,
  "zhipu-color": zhipuRaw,
  "doubao-color": doubaoRaw,
  "minimax-color": minimaxRaw,
  "newapi-color": newApiRaw,
  openrouter: openRouterRaw,
};

const maskCache = new Map<string, CSSProperties>();

/** 把 SVG 原文当蒙版：只保留轮廓，颜色跟随文字。 */
function logoMaskStyle(raw: string): CSSProperties {
  const cached = maskCache.get(raw);
  if (cached) return cached;
  const image = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(raw)}")`;
  const style: CSSProperties = {
    backgroundColor: "currentColor",
    maskImage: image,
    WebkitMaskImage: image,
    maskSize: "contain",
    WebkitMaskSize: "contain",
    maskRepeat: "no-repeat",
    WebkitMaskRepeat: "no-repeat",
    maskPosition: "center",
    WebkitMaskPosition: "center",
  };
  maskCache.set(raw, style);
  return style;
}

/** 方块 logo：`md` 40（窗口标题）、`sm` 32（列表行）、`xs` 20（36 高的模型行）。 */
export function ProviderLogo({
  logo,
  size = "sm",
}: {
  logo: string | null | undefined;
  size?: "xs" | "sm" | "md";
}) {
  const raw = logo ? PROVIDER_LOGOS[logo] : undefined;
  const box = size === "md" ? "h-10 w-10" : size === "sm" ? "h-8 w-8" : "h-5 w-5";
  const icon = size === "md" ? 24 : size === "sm" ? 20 : 16;
  return (
    <span
      aria-hidden
      className={`${box} inline-flex shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors group-hover:text-fg`}
      data-logo={raw ? logo : PROVIDER_LOGO_GENERIC}
    >
      {raw ? (
        <span
          className="inline-block"
          style={{ width: icon, height: icon, ...logoMaskStyle(raw) }}
        />
      ) : (
        <Plug size={icon - 4} />
      )}
    </span>
  );
}
