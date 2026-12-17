/**
 * 「连接 {服务商}」两步弹窗（api-first 稿）：本机服务打开就拉并进第二步、默认只勾对话模型；
 * 拉不到一行红字、可手动添加；要 Key 的点「获取模型列表」才拉，「上一步」再回来不重拉；
 * 改 Key 清掉列表和勾选、手输的留着；地址没被允许时先确认再拉；取消时删草稿 Key。
 * 和核心打交道的几步（写草稿 Key、拉列表、保存）都换成假的，只测界面怎么走。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ME_DISCOVERY_ERROR,
  type MeDiscoveredModel,
  type MeDiscoveryResult,
  type MePreset,
} from "./mePresetTypes";

const setup = vi.hoisted(() => ({
  writeDraftKey: vi.fn(async (providerId: string, _secret: string) => `keychain:${providerId}/1`),
  dropDraftKey: vi.fn(async (_providerId: string) => {}),
  discoverDraft: vi.fn(
    async (_input: unknown): Promise<MeDiscoveryResult> => ({ ok: true, models: [] }),
  ),
  trustDraftOrigin: vi.fn(async (_keyRef: string, _origin: string) => {}),
  savePresetProvider: vi.fn(async (_input: unknown) => null),
}));
vi.mock("./mePresetSetup", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...setup,
}));

/** 动态导入语言包和组件慢，渲染用例放宽超时。 */
const RENDER_TIMEOUT_MS = 30_000;

const LOCAL: MePreset = {
  id: "ollama",
  group: "local",
  order: 1,
  label: "Ollama",
  logo: "ollama",
  key: { required: false },
  docs_url: "https://example.com/docs",
  connections: [
    {
      id: "openai",
      type: "openai_compatible",
      base_url: "http://127.0.0.1:11434/v1",
      base_url_required: true,
      auth_style: "none",
      model_list: { format: "openai", url: "/models" },
    },
  ],
};

const CLOUD: MePreset = {
  ...LOCAL,
  id: "cloudy",
  group: "cloud",
  label: "Cloudy",
  logo: "generic",
  key: { required: true, get_url: "https://example.com/keys" },
  connections: [
    { ...LOCAL.connections[0], base_url: "https://api.example.com/v1", auth_style: "bearer" },
  ],
};

const model = (id: string, extra: Partial<MeDiscoveredModel> = {}): MeDiscoveredModel => ({
  id,
  label: id,
  kind: "chat",
  context_window: null,
  capabilities: {},
  configured_as: null,
  ...extra,
});

beforeAll(async () => {
  const { initI18n } = await import("../../../i18n");
  await initI18n("zh-CN");
});

beforeEach(() => {
  for (const fn of Object.values(setup)) fn.mockClear();
});

afterEach(() => {
  cleanup();
});

async function open(preset: MePreset, taken: string[] = []) {
  const { MePresetDrawer } = await import("./MePresetDrawer");
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(
    <MePresetDrawer
      preset={preset}
      takenIds={new Set(taken)}
      onClose={onClose}
      onSaved={onSaved}
    />,
  );
  return { onClose, onSaved };
}

const saveButton = () => screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
const submit = () => screen.getByTestId("me-connect-submit") as HTMLButtonElement;
const box = (name: string) =>
  screen.getByText(name).closest("label")?.querySelector("input") as HTMLInputElement;

/** 填 Key 并点「获取模型列表」。 */
async function fetchWithKey(secret = "sk-test") {
  fireEvent.change(screen.getByTestId("me-preset-key"), { target: { value: secret } });
  await act(async () => fireEvent.click(submit()));
}

describe("MePresetDrawer", () => {
  it(
    "本机服务打开就拉；默认勾对话模型，非对话和已添加的不可勾；保存带上勾选的",
    async () => {
      setup.discoverDraft.mockResolvedValueOnce({
        ok: true,
        models: [
          model("qwen3:8b", { context_window: 40960 }),
          model("bge-m3", { kind: "embedding" }),
          model("phi4", { configured_as: "phi4" }),
        ],
      });
      const { onSaved } = await open(LOCAL, ["ollama"]);
      await screen.findByText("qwen3:8b");
      expect(screen.getByText("Ollama · 选择模型")).toBeTruthy();
      expect(setup.writeDraftKey).not.toHaveBeenCalled();
      expect(setup.discoverDraft).toHaveBeenCalledWith(expect.objectContaining({ keyRef: null }));
      expect(box("qwen3:8b").checked).toBe(true);
      expect(box("bge-m3").checked).toBe(false);
      expect(box("bge-m3").disabled).toBe(true);
      expect(box("phi4").disabled).toBe(true);
      expect(screen.getByText("已选 1 个")).toBeTruthy();

      await act(async () => fireEvent.click(saveButton()));
      const input = setup.savePresetProvider.mock.calls[0][0] as {
        providerId: string;
        models: unknown[];
      };
      expect(input.providerId).not.toBe("ollama");
      expect(input.models).toEqual([{ provider_model_name: "qwen3:8b", context_window: 40960 }]);
      expect(onSaved).toHaveBeenCalledWith(null);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    "拉不到：第一步一行红字，点手动添加进第二步，回车加一个，保存带手填的",
    async () => {
      setup.discoverDraft.mockResolvedValueOnce({
        ok: false,
        error: { code: ME_DISCOVERY_ERROR.CONNECTION_FAILED, detail: { local: true, port: 11434 } },
      });
      await open(LOCAL);
      expect((await screen.findByRole("alert")).textContent).toContain("11434");
      expect(submit().textContent).toBe("重试");
      fireEvent.click(screen.getByTestId("me-connect-manual"));
      expect(saveButton().disabled).toBe(true);
      const input = screen.getByTestId("me-manual-model-input");
      fireEvent.change(input, { target: { value: " llama3 " } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.getByText("llama3")).toBeTruthy();
      await act(async () => fireEvent.click(saveButton()));
      expect(setup.savePresetProvider.mock.calls[0][0]).toMatchObject({
        models: [{ provider_model_name: "llama3" }],
      });
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    "要 Key 的：没填不能点；点了写草稿 Key 再拉；上一步再下一步不重拉、勾选还在",
    async () => {
      setup.discoverDraft.mockResolvedValueOnce({ ok: true, models: [model("m1"), model("m2")] });
      await open(CLOUD);
      expect(setup.discoverDraft).not.toHaveBeenCalled();
      expect(submit().disabled).toBe(true);
      await fetchWithKey();
      expect(setup.writeDraftKey).toHaveBeenCalledTimes(1);
      expect(setup.discoverDraft).toHaveBeenCalledWith(
        expect.objectContaining({ keyRef: expect.stringMatching(/^keychain:/) }),
      );
      await screen.findByText("m1");
      expect(saveButton().disabled).toBe(true);
      fireEvent.click(box("m2"));
      expect(saveButton().disabled).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "上一步" }));
      expect(submit().textContent).toBe("下一步");
      await act(async () => fireEvent.click(submit()));
      expect(setup.discoverDraft).toHaveBeenCalledTimes(1);
      expect(box("m2").checked).toBe(true);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    "拿到列表后改 Key：列表和勾选清掉、提示重新获取；手输的 ID 留着且仍勾着",
    async () => {
      setup.discoverDraft
        .mockResolvedValueOnce({ ok: true, models: [model("m1")] })
        .mockResolvedValueOnce({ ok: true, models: [model("m9")] });
      await open(CLOUD);
      await fetchWithKey();
      await screen.findByText("m1");
      fireEvent.click(box("m1"));
      fireEvent.click(screen.getByTestId("me-select-models-manual"));
      const input = screen.getByTestId("me-manual-model-input");
      fireEvent.change(input, { target: { value: "my-model" } });
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: "上一步" }));

      fireEvent.change(screen.getByTestId("me-preset-key"), { target: { value: "sk-other" } });
      expect(screen.getByText(/请重新获取模型列表/)).toBeTruthy();
      expect(submit().textContent).toBe("获取模型列表");
      await act(async () => fireEvent.click(submit()));
      await screen.findByText("m9");
      expect(screen.queryByText("m1")).toBeNull();
      expect(box("my-model").checked).toBe(true);
      expect(screen.getByText("已选 1 个")).toBeTruthy();
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    "地址还没被允许：先显示 Key 会发往哪里，点允许后登记再拉",
    async () => {
      setup.discoverDraft
        .mockResolvedValueOnce({
          ok: false,
          error: {
            code: ME_DISCOVERY_ERROR.ORIGIN_NOT_TRUSTED,
            detail: { origin: "https://api.example.com" },
          },
        })
        .mockResolvedValueOnce({ ok: true, models: [model("m1")] });
      await open(CLOUD);
      await fetchWithKey();
      expect(await screen.findByText(/Key 会发往 https:\/\/api\.example\.com/)).toBeTruthy();
      expect(submit().textContent).toBe("信任并获取模型");
      await act(async () => fireEvent.click(submit()));
      expect(setup.trustDraftOrigin).toHaveBeenCalledWith(
        expect.stringMatching(/^keychain:/),
        "https://api.example.com",
      );
      await waitFor(() => expect(screen.getByText("m1")).toBeTruthy());
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    "取消：写过草稿 Key 才删；没写过不删",
    async () => {
      const first = await open(CLOUD);
      fireEvent.click(screen.getByRole("button", { name: "取消" }));
      expect(first.onClose).toHaveBeenCalled();
      expect(setup.dropDraftKey).not.toHaveBeenCalled();
      cleanup();

      const second = await open(CLOUD);
      await fetchWithKey();
      await screen.findByText("Cloudy · 选择模型");
      fireEvent.click(screen.getByRole("button", { name: "关闭" }));
      expect(second.onClose).toHaveBeenCalled();
      expect(setup.dropDraftKey).toHaveBeenCalledTimes(1);
    },
    RENDER_TIMEOUT_MS,
  );
});
