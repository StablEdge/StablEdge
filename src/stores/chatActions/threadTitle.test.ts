import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../i18n/t", () => ({
  tChat: (key: string) => (key === "tabs.defaultTitle" ? "New conversation" : key),
}));
vi.mock("../../i18n", () => ({
  getLocale: () => "en-US",
}));
const sidecarPostJsonMock = vi.hoisted(() => vi.fn());
const modelStoreState = vi.hoisted(() => ({
  models: [{ key: "naming-model", autoNaming: true }],
  loadModels: vi.fn(),
}));
vi.mock("../../platform/sidecar", () => ({
  sidecarPostJson: sidecarPostJsonMock,
}));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn() },
}));
vi.mock("../modelStore", () => ({
  useModelStore: {
    getState: () => modelStoreState,
  },
}));

describe("resolveThreadDisplayTitle", () => {
  beforeEach(() => {
    vi.resetModules();
    sidecarPostJsonMock.mockReset();
    modelStoreState.models = [{ key: "naming-model", autoNaming: true }];
    modelStoreState.loadModels.mockReset();
  });

  it("空标题与历史默认标题返回当前 locale 默认名", async () => {
    const { resolveThreadDisplayTitle, isDefaultThreadTitle } = await import("./threadTitle");
    expect(resolveThreadDisplayTitle("")).toBe("New conversation");
    expect(resolveThreadDisplayTitle("新对话")).toBe("New conversation");
    expect(isDefaultThreadTitle("New conversation")).toBe(true);
  });

  it("自定义标题原样返回", async () => {
    const { resolveThreadDisplayTitle } = await import("./threadTitle");
    expect(resolveThreadDisplayTitle("My project notes")).toBe("My project notes");
  });

  it("清理模型输出，完整保留超过 10 个字的标题", async () => {
    const { normalizeGeneratedThreadTitle } = await import("./threadTitle");
    expect(normalizeGeneratedThreadTitle('标题："分析浏览器数据清理策略"')).toBe(
      "分析浏览器数据清理策略",
    );
    expect(normalizeGeneratedThreadTitle("# 自动命名修复")).toBe("自动命名修复");
    expect(normalizeGeneratedThreadTitle("标题：# 自动命名修复")).toBe("自动命名修复");
    expect(normalizeGeneratedThreadTitle("排查 claude code 登录失败")).toBe(
      "排查claude code登录失败",
    );
    expect(Array.from(normalizeGeneratedThreadTitle("长".repeat(50))).length).toBe(30);
  });

  it("字母语言保留空格并限制在 12 个单词以内", async () => {
    const { normalizeGeneratedThreadTitle } = await import("./threadTitle");
    expect(
      normalizeGeneratedThreadTitle(
        "Title: Improve automatic conversation naming across every supported desktop language today and tomorrow now",
      ),
    ).toBe(
      "Improve automatic conversation naming across every supported desktop language today and tomorrow",
    );
  });

  it("P-035：模型标题超过上限（像在回答问题）时返回 null，保留首句兜底", async () => {
    sidecarPostJsonMock.mockResolvedValueOnce({
      title: "西湖以秀丽的湖光山色和丰富的人文古迹闻名，是中国最著名的风景名胜之一",
    });
    const { generateThreadTitleFromFirstMessage } = await import("./threadTitle");
    await expect(
      generateThreadTitleFromFirstMessage("West Lake famous for?", "thread-c"),
    ).resolves.toBeNull();
    sidecarPostJsonMock.mockResolvedValueOnce({ title: "West Lake Highlights" });
    await expect(
      generateThreadTitleFromFirstMessage("West Lake famous for?", "thread-d"),
    ).resolves.toBe("West Lake Highlights");
  });

  it("兜底标题取首条消息的第一句，不在半句处截断", async () => {
    const { fallbackThreadTitle } = await import("./threadTitle");
    expect(fallbackThreadTitle("<file:1|a.ts|a.ts>  请帮我实现自动命名功能")).toBe(
      "请帮我实现自动命名功能",
    );
    expect(fallbackThreadTitle("你可以生成图片吗？现在需要一张海报")).toBe("你可以生成图片吗");
    expect(fallbackThreadTitle("好的，我们现在要回归测试插件工作区。然后……")).toBe(
      "好的，我们现在要回归测试插件工作区",
    );
    // 只有附件时回落到默认名（空串，展示时映射为当前 locale 的「新对话」）。
    expect(fallbackThreadTitle("<file:1|a.png|a.png>")).toBe("");
  });

  it("同一个对话 id 只允许触发一次自动命名", async () => {
    const { claimThreadTitleGeneration } = await import("./threadTitle");
    expect(claimThreadTitleGeneration("thread-a")).toBe(true);
    expect(claimThreadTitleGeneration("thread-a")).toBe(false);
    expect(claimThreadTitleGeneration("thread-b")).toBe(true);
  });

  it("通过 sidecar 生成端 API 生成标题", async () => {
    sidecarPostJsonMock.mockResolvedValueOnce({ title: "# 自动命名修复" });
    const { generateThreadTitleFromFirstMessage } = await import("./threadTitle");
    await expect(generateThreadTitleFromFirstMessage("请修复自动命名", "thread-a")).resolves.toBe(
      "自动命名修复",
    );
    expect(sidecarPostJsonMock).toHaveBeenCalledWith("/api/v1/agent/thread-title/generate", {
      first_user_message: "请修复自动命名",
      model_key: "naming-model",
      ui_locale: "en-US",
      thread_id: "thread-a",
    });
  });

  it("可见目录里没有自动命名模型时，用最便宜的模型命名", async () => {
    const priced = (key: string, input: string, output: string) => ({
      key,
      autoNaming: false,
      pricing: {
        currency: "CNY",
        price_per_million_input_tokens: input,
        price_per_million_output_tokens: output,
      },
    });
    modelStoreState.models = [
      priced("opus", "15", "75"),
      { key: "unpriced", autoNaming: false },
      priced("flash", "0.5", "2"),
    ] as typeof modelStoreState.models;
    sidecarPostJsonMock.mockResolvedValueOnce({ title: "修复自动命名" });
    const { generateThreadTitleFromFirstMessage } = await import("./threadTitle");

    await expect(generateThreadTitleFromFirstMessage("请修复自动命名", "thread-b")).resolves.toBe(
      "修复自动命名",
    );
    expect(sidecarPostJsonMock).toHaveBeenCalledWith(
      "/api/v1/agent/thread-title/generate",
      expect.objectContaining({ model_key: "flash" }),
    );
  });

  it("目录全无定价时退到第一个模型；目录为空才跳过", async () => {
    const { pickNamingModelKey } = await import("./threadTitle");
    expect(
      pickNamingModelKey([
        { key: "a", autoNaming: false },
        { key: "b", autoNaming: false },
      ] as Parameters<typeof pickNamingModelKey>[0]),
    ).toBe("a");
    expect(pickNamingModelKey([])).toBeNull();
  });

  it("P-034：0 价不当最便宜，声明不能对话的模型不挑（含 auto_naming 标记）", async () => {
    const { pickNamingModelKey } = await import("./threadTitle");
    const priced = (key: string, price: string, extra: Record<string, unknown> = {}) => ({
      key,
      pricing: {
        currency: "CNY",
        price_per_million_input_tokens: price,
        price_per_million_output_tokens: price,
      },
      ...extra,
    });
    const models = [
      priced("zero-priced", "0"),
      priced("no-chat", "0.1", { chatCapable: false, autoNaming: true }),
      priced("chat", "2"),
    ] as Parameters<typeof pickNamingModelKey>[0];
    expect(pickNamingModelKey(models)).toBe("chat");
    expect(
      pickNamingModelKey([priced("only-no-chat", "1", { chatCapable: false })] as Parameters<
        typeof pickNamingModelKey
      >[0]),
    ).toBeNull();
  });
});
