/**
 * 开源 / 本地部署与自建网关方案的品牌图标注册表（本地推理：Ollama、vLLM、
 * llama.cpp、LocalAI、Xinference；网关：CC Switch、LiteLLM、New API、Higress、Kong、
 * Sub2API）。
 *
 * 与 `components/Chat/modelSelectorBranding.tsx` 的 ICON_BY_PREFIX 分开：那张表按
 * model_key 前缀认「模型是谁家的」，这张表按部署方案 id 认「模型从哪里接进来」，两者
 * 不混用。0.4.5 里还没有任何界面显示部署方案或接入方式（2026-11-22 排查结论见
 * src/assets/deploy-icons/SOURCES.md），本表先入库待用：0.4.6 个人版（Me）的
 * 「自定义 API 接入」里选择接入预设时，按预设 id 取图标和名称，用 `BrandSvgIcon`
 * 渲染（与模型图标同走同目录的 prepareSvg，单色跟随 currentColor）。
 *
 * 新增方案只加一行数据，业务代码里不写按方案分支。
 */
import ollamaRaw from "../../assets/deploy-icons/ollama.svg?raw";
import ccSwitchRaw from "../../assets/deploy-icons/ccswitch.svg?raw";
import vllmRaw from "../../assets/deploy-icons/vllm.svg?raw";
import llamaCppRaw from "../../assets/deploy-icons/llamacpp.svg?raw";
import localAiRaw from "../../assets/deploy-icons/localai.svg?raw";
import xinferenceRaw from "../../assets/deploy-icons/xinference.svg?raw";
import liteLlmRaw from "../../assets/deploy-icons/litellm.svg?raw";
import newApiRaw from "../../assets/deploy-icons/newapi.svg?raw";
import higressRaw from "../../assets/deploy-icons/higress.svg?raw";
import kongRaw from "../../assets/deploy-icons/kong.svg?raw";
import sub2apiRaw from "../../assets/deploy-icons/sub2api.svg?raw";

export interface DeploymentBrand {
  /** 接入预设 id，小写。 */
  readonly id: string;
  /** 展示名（品牌名，不翻译）。 */
  readonly name: string;
  /** 原始 SVG 文本，交给 BrandSvgIcon / prepareSvg。 */
  readonly raw: string;
}

export const DEPLOYMENT_BRANDS: ReadonlyArray<DeploymentBrand> = [
  { id: "ollama", name: "Ollama", raw: ollamaRaw },
  { id: "cc-switch", name: "CC Switch", raw: ccSwitchRaw },
  { id: "vllm", name: "vLLM", raw: vllmRaw },
  { id: "llama-cpp", name: "llama.cpp", raw: llamaCppRaw },
  { id: "localai", name: "LocalAI", raw: localAiRaw },
  { id: "xinference", name: "Xinference", raw: xinferenceRaw },
  { id: "litellm", name: "LiteLLM", raw: liteLlmRaw },
  { id: "new-api", name: "New API", raw: newApiRaw },
  { id: "higress", name: "Higress", raw: higressRaw },
  { id: "kong", name: "Kong", raw: kongRaw },
  { id: "sub2api", name: "Sub2API", raw: sub2apiRaw },
];

/** 按预设 id（大小写不敏感）取部署方案品牌；未登记返回 null，由调用方回退通用图标。 */
export function deploymentBrandById(id: string | undefined): DeploymentBrand | null {
  if (!id) return null;
  const k = id.toLowerCase();
  return DEPLOYMENT_BRANDS.find((brand) => brand.id === k) ?? null;
}
