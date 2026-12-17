import { describe, expect, it } from "vitest";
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
import { DEPLOYMENT_BRANDS, deploymentBrandById } from "./deploymentBranding";

const EXPECTED = [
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
] as const;

describe("部署方案品牌注册表", () => {
  it.each([...EXPECTED, { id: "CC-Switch", name: "CC Switch", raw: ccSwitchRaw }])(
    "$id 命中 $name",
    ({ id, name, raw }) => {
      const brand = deploymentBrandById(id);
      expect(brand?.name).toBe(name);
      expect(brand?.raw).toBe(raw);
    },
  );

  it("注册表与期望清单一一对应，没有漏登或多登", () => {
    expect(DEPLOYMENT_BRANDS.map((brand) => brand.id)).toEqual(EXPECTED.map((item) => item.id));
  });

  it.each(["lmstudio", "openrouter", "sglang", "llamacpp", "", undefined])(
    "%s 未登记返回 null",
    (id) => {
      expect(deploymentBrandById(id)).toBeNull();
    },
  );

  it("id 唯一且为小写短横线，图标单色、统一 24 视口、无 style / title", () => {
    const ids = DEPLOYMENT_BRANDS.map((brand) => brand.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const brand of DEPLOYMENT_BRANDS) {
      expect(brand.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(brand.raw).toContain('viewBox="0 0 24 24"');
      expect(brand.raw).not.toMatch(/fill="#/);
      expect(brand.raw).not.toMatch(/<style|<title|style="|<image|Gradient/);
    }
  });

  it("部署方案不混进模型前缀：模型 key 查不到部署品牌", () => {
    expect(deploymentBrandById("gpt-5")).toBeNull();
  });
});
