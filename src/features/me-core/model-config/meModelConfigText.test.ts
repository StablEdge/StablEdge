/**
 * 模型配置页 v3 的纯逻辑：拉列表失败的一行字、模型行右侧说明、「本机」判断、刷新后的新增 / 上游已没有。
 */
import { describe, expect, it } from "vitest";
import type { MeModel } from "../meCoreTypes";
import {
  contextLabel,
  discoveryErrorText,
  isChatModel,
  modelMetaText,
  savedModelTags,
} from "./meDiscoveryText";
import { diffModels } from "./meModelDiff";
import { ME_DISCOVERY_ERROR, type MeDiscoveredModel } from "./mePresetTypes";
import { isLoopbackUrl, loopbackPort } from "./meUrl";

/** 把键和参数原样拼出来，断言走的是哪条文案。 */
const keyT = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key;

function discovered(id: string, extra: Partial<MeDiscoveredModel> = {}): MeDiscoveredModel {
  return {
    id,
    label: id,
    kind: "chat",
    context_window: null,
    capabilities: {},
    configured_as: null,
    ...extra,
  };
}

function configured(modelId: string, upstream: string | null): MeModel {
  return {
    model_id: modelId,
    provider_id: "ollama",
    config: upstream ? { provider_model_name: upstream } : {},
  } as unknown as MeModel;
}

describe("discoveryErrorText", () => {
  it("本机连不上说端口，远端说主机，都没有时用通用句", () => {
    const code = ME_DISCOVERY_ERROR.CONNECTION_FAILED;
    expect(discoveryErrorText(keyT, { code, detail: { local: true, port: 1234 } })).toBe(
      'meCore.cfg.err.connectLocal{"port":1234}',
    );
    expect(discoveryErrorText(keyT, { code, detail: { host: "api.example.com" } })).toBe(
      'meCore.cfg.err.connect{"host":"api.example.com"}',
    );
    expect(discoveryErrorText(keyT, { code })).toBe("meCore.cfg.err.connectUnknown");
  });

  it("两种超时同一句；认证、没 Key、不支持、格式不认识各一句", () => {
    for (const code of [ME_DISCOVERY_ERROR.CONNECT_TIMEOUT, ME_DISCOVERY_ERROR.READ_TIMEOUT]) {
      expect(discoveryErrorText(keyT, { code, detail: { host: "h" } })).toBe(
        'meCore.cfg.err.timeout{"host":"h"}',
      );
    }
    expect(discoveryErrorText(keyT, { code: ME_DISCOVERY_ERROR.AUTH_FAILED })).toBe(
      "meCore.cfg.err.auth",
    );
    expect(discoveryErrorText(keyT, { code: ME_DISCOVERY_ERROR.NO_ENABLED_KEY })).toBe(
      "meCore.cfg.err.noKey",
    );
    expect(discoveryErrorText(keyT, { code: ME_DISCOVERY_ERROR.NOT_SUPPORTED })).toBe(
      "meCore.cfg.err.notSupported",
    );
    expect(discoveryErrorText(keyT, { code: ME_DISCOVERY_ERROR.BAD_RESPONSE })).toBe(
      "meCore.cfg.err.badResponse",
    );
  });

  it("不认识的码带上接口自己的说明，没有说明时带码", () => {
    expect(discoveryErrorText(keyT, { code: "X", message: "boom" })).toBe(
      'meCore.cfg.err.other{"message":"boom"}',
    );
    expect(discoveryErrorText(keyT, { code: "X" })).toBe('meCore.cfg.err.other{"message":"X"}');
  });
});

describe("模型行说明", () => {
  it("上下文长度缩写和对话模型选择器同一个函数", () => {
    expect(contextLabel(40960)).toBe("40K");
    expect(contextLabel(128_000)).toBe("128K");
    expect(contextLabel(1_000_000)).toBe("1M");
    expect(contextLabel(1048576)).toBe("1M");
    expect(contextLabel(999_999)).toBe("1M");
    expect(contextLabel(1_500_000)).toBe("1.5M");
    expect(contextLabel(null)).toBeNull();
    expect(contextLabel(0)).toBeNull();
  });

  it("unknown 当对话模型；其余用途不是", () => {
    expect(isChatModel(discovered("a", { kind: "unknown" }))).toBe(true);
    expect(isChatModel(discovered("a", { kind: "embedding" }))).toBe(false);
  });

  it("对话模型列长度和能力；非对话只写用途；已添加的写已添加", () => {
    const chat = discovered("qwen3", {
      context_window: 40960,
      capabilities: { tools: true, thinking: true },
    });
    expect(modelMetaText(keyT, chat)).toBe("40K · meCore.cfg.cap.tools · meCore.cfg.cap.thinking");
    expect(modelMetaText(keyT, discovered("e", { kind: "embedding" }))).toBe(
      'meCore.cfg.kind.embedding{"defaultValue":"embedding"}',
    );
    expect(modelMetaText(keyT, discovered("q", { configured_as: "q" }))).toBe(
      "meCore.cfg.model.added",
    );
  });
});

describe("本机地址", () => {
  it("127.0.0.1、localhost、[::1] 算本机，局域网地址和坏地址不算", () => {
    expect(isLoopbackUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLoopbackUrl("http://localhost:1234")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:8000")).toBe(true);
    expect(isLoopbackUrl("http://192.168.1.5:11434")).toBe(false);
    expect(isLoopbackUrl("not a url")).toBe(false);
  });

  it("端口只对本机地址给出", () => {
    expect(loopbackPort("http://127.0.0.1:11434")).toBe("11434");
    expect(loopbackPort("http://localhost")).toBeNull();
    expect(loopbackPort("https://api.example.com:8443")).toBeNull();
    expect(loopbackPort(null)).toBeNull();
  });
});

describe("diffModels", () => {
  it("新出现的对话模型算新增；已配的、非对话的不算；上游没了的已配模型列出来", () => {
    const diff = diffModels(
      [
        discovered("qwen3:8b"),
        discovered("llama3"),
        discovered("bge-m3", { kind: "embedding" }),
        discovered("phi4", { configured_as: "phi4" }),
      ],
      [configured("llama3", "llama3"), configured("gemma", "gemma:2b"), configured("tts", null)],
    );
    expect(diff.added.map((item) => item.id)).toEqual(["qwen3:8b"]);
    expect(diff.gone.map((item) => item.model_id)).toEqual(["gemma"]);
  });

  it("已存模型的标签：最大输出只写手填的或能力表的，窗口一半估的不写（P-040b）", () => {
    const base = configured("m", "m");
    const output = (model: MeModel) =>
      savedModelTags(keyT, model).filter((tag) => tag.startsWith("meCore.cfg.cap.maxOutput"));
    expect(output({ ...base, config: { max_output_tokens: 8000 } })).toEqual([
      'meCore.cfg.cap.maxOutput{"value":"8K"}',
    ]);
    expect(
      output({ ...base, effective_max_output_tokens: 16384, max_output_tokens_source: "table" }),
    ).toEqual(['meCore.cfg.cap.maxOutput{"value":"16K"}']);
    expect(
      output({
        ...base,
        effective_max_output_tokens: 64000,
        max_output_tokens_source: "context_half",
      }),
    ).toEqual([]);
  });
});
