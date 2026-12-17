import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const root = resolve(process.cwd(), "plugin/com.stabledge.index-tts");
const html = await readFile(resolve(root, "payload/ui/index.html"), "utf8");
const source = await readFile(resolve(root, "payload/ui/app.js"), "utf8");

const GPU_REPORT = {
  gpus: [{ name: "NVIDIA GeForce RTX 4070", vram_mib: 8188 }],
  cpu_threads: 16,
  recommended: "gpu",
  reasons: ["检测到 NVIDIA 显卡（8188 MiB 显存），可用 GPU 加速"],
  cuda_possible: true,
};

const CPU_REPORT = {
  gpus: [],
  cpu_threads: 8,
  recommended: "cpu",
  reasons: ["未检测到可用的 NVIDIA 显卡或驱动"],
  cuda_possible: true,
};

async function setup(runtimeStatus = {}, hardware = GPU_REPORT) {
  const dom = new JSDOM(html, {
    runScripts: "outside-only",
    url: "https://asset.localhost/plugin/index.html",
  });
  dom.window.URL.createObjectURL = vi.fn(() => "blob:generated-text");
  dom.window.URL.revokeObjectURL = vi.fn();
  const listeners = new Map();
  const values = new Map();
  const snapshots = [];
  const api = {
    ready: vi.fn(async () => ({
      plugin_id: "com.stabledge.index-tts",
      workspace_id: "main",
      placement: "replace_editor",
      locale: "zh-CN",
      theme: "light",
    })),
    i18n: {
      locale: "zh-CN",
      t: (_key, fallback) => fallback,
      messages: () => ({}),
      onChange: vi.fn(() => () => {}),
    },
    context: {
      publish: vi.fn(async (snapshot) => {
        snapshots.push(structuredClone(snapshot));
        return { version: snapshots.length };
      }),
    },
    events: {
      on: vi.fn((name, listener) => {
        listeners.set(name, listener);
        return () => listeners.delete(name);
      }),
      emit: vi.fn(async () => null),
    },
    storage: {
      get: vi.fn(async (key) => values.get(key) ?? null),
      set: vi.fn(async (key, value) => {
        values.set(key, structuredClone(value));
        return null;
      }),
      delete: vi.fn(async (key) => {
        values.delete(key);
        return null;
      }),
      blob: {
        put: vi.fn(),
        delete: vi.fn(async () => null),
        list: vi.fn(async () => []),
      },
    },
    worker: {
      invoke: vi.fn(async (_target, operation, input) => {
        if (operation === "runtime.status" || operation === "runtime.save_config") {
          if (operation === "runtime.save_config") Object.assign(runtimeStatus, input);
          return {
            output: {
              state: "not_installed",
              installed: false,
              running: false,
              used_bytes: 0,
              budget_bytes: 64 * 1024 ** 3,
              phase: null,
              message: null,
              model_ready: false,
              model_dir: "C:\\runtime\\ai\\com.stabledge.index-tts\\model",
              model_missing: ["config.yaml"],
              mode: "local",
              device: "gpu",
              base_url: "",
              remote_token_set: false,
              ...runtimeStatus,
            },
          };
        }
        if (operation === "runtime.hardware") return { output: hardware };
        if (operation === "runtime.health")
          return { output: { status: "ready", model: "IndexTTS-2" } };
        if (operation === "runtime.start") {
          Object.assign(runtimeStatus, { state: "installed", installed: true, running: true });
          return { output: { ...runtimeStatus } };
        }
        if (operation === "runtime.install") return { output: { state: "installing" } };
        if (operation === "runtime.open_model_dir") {
          return { output: { path: "C:\\runtime\\ai\\com.stabledge.index-tts\\model" } };
        }
        if (operation === "runtime.open_model_source") {
          return { output: { url: "https://hf-mirror.com/IndexTeam/IndexTTS-2" } };
        }
        // 宿主只回 blob 与清单声明过的响应头，时长这类语义由插件自己解读。
        if (operation === "runtime.request") {
          return {
            output: {
              blob: { blob_id: "blob-out", src: "blob:out", size_bytes: 2048 },
              headers: {
                "x-indextts-duration-seconds": "3.250",
                "x-indextts-generation-ms": "1200",
                "x-indextts-duration-mode": "natural",
              },
            },
          };
        }
        throw new Error("not available in UI unit test");
      }),
    },
    ui: {
      setTitle: vi.fn(async () => null),
      setDirty: vi.fn(async () => null),
      requestPlacement: vi.fn(async () => null),
      close: vi.fn(async () => null),
    },
  };
  Object.defineProperty(dom.window, "stabledgePlugin", { value: api });
  // JSDOM 的 confirm 未实现且返回 undefined（假值），不覆写的话所有二次确认
  // 都会被当成"用户取消"，测不到确认之后的行为。
  dom.window.confirm = () => true;
  dom.window.eval(source);
  await vi.waitFor(() => expect(api.ready).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(snapshots.length).toBeGreaterThan(0));
  return { dom, listeners, snapshots, values, api };
}

describe("IndexTTS Studio workspace", () => {
  it("never exposes a managed runtime token", async () => {
    const { dom, snapshots, values } = await setup();
    const text = dom.window.document.querySelector("#text");
    text.value = "测试文本";
    text.dispatchEvent(new dom.window.Event("input", { bubbles: true }));

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 450));

    expect(JSON.stringify([...values.entries()])).not.toContain("token");
    expect(snapshots.at(-1).constraints.runtime_token_is_never_exposed_to_plugin).toBe(true);
  });

  it("applies Agent prepare actions without selecting files and keeps voice rights confirmed", async () => {
    const { dom, listeners, snapshots } = await setup();
    const listener = listeners.get("agent.custom");
    expect(listener).toBeTypeOf("function");

    listener({
      event: "tts_prepare",
      payload: {
        text: "你好，欢迎使用 IndexTTS。",
        emotion_mode: "text",
        emotion_text: "温暖、平静",
        emotion_alpha: 0.55,
        target_duration_seconds: 4.2,
      },
    });

    await vi.waitFor(() =>
      expect(dom.window.document.querySelector("#text").value).toContain("IndexTTS"),
    );
    await vi.waitFor(() => expect(snapshots.at(-1).draft.emotion_mode).toBe("text"));
    expect(dom.window.document.querySelector("#speaker-audio").files).toHaveLength(0);
    expect(dom.window.document.querySelector("#rights-confirmed").checked).toBe(true);
    expect(snapshots.at(-1).draft.target_duration_seconds).toBe(4.2);
  });

  // 转发通道改成按清单声明的具名请求后，UI 递交的形状必须与 plugin.json 里的
  // ai_runtime.endpoints.requests.synthesize 对得上：字段进 fields、blob id 进
  // blobs、结果元数据从响应头读。任何一处对不上，宿主要么丢字段要么直接拒绝。
  it("submits synthesis as a declared named request and reads result headers", async () => {
    const { dom, api } = await setup({
      state: "ready",
      installed: true,
      running: true,
      model_ready: true,
    });
    const doc = dom.window.document;
    api.storage.blob.put.mockResolvedValue({
      blob_id: "blob-speaker",
      src: "blob:speaker",
      size_bytes: 3,
    });

    doc.querySelector("#text").value = "测试合成文本";
    doc.querySelector("#rights-confirmed").checked = true;
    const file = new dom.window.File([new Uint8Array([1, 2, 3])], "voice.wav", {
      type: "audio/wav",
    });
    Object.defineProperty(doc.querySelector("#speaker-audio"), "files", {
      value: [file],
      configurable: true,
    });

    doc.querySelector("#generate").dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    await vi.waitFor(() => {
      const call = api.worker.invoke.mock.calls.find(
        ([, operation]) => operation === "runtime.request",
      );
      expect(call).toBeTruthy();
      const [, , input] = call;
      expect(input.name).toBe("synthesize");
      expect(input.fields.text).toBe("测试合成文本");
      expect(input.fields.rights_confirmed).toBe(true);
      expect(input.blobs).toEqual({ speaker_audio: "blob-speaker", emotion_audio: null });
      // blob id 走 blobs，绝不能混进 fields——那样它会被当成普通文本字段转发出去。
      expect(JSON.stringify(input.fields)).not.toContain("blob-speaker");
    });
    await vi.waitFor(() => expect(doc.querySelector("#result-meta").textContent).toContain("3.25"));
  });

  it("clears transient install messages after the runtime becomes installed", async () => {
    const runtimeStatus = {
      state: "installing",
      installed: false,
      model_ready: false,
      message: "正在安装 Python 环境与 GPU 依赖…",
    };
    const { dom } = await setup(runtimeStatus);
    const doc = dom.window.document;
    await vi.waitFor(() =>
      expect(doc.querySelector("#runtime-message").textContent).toContain("正在安装"),
    );

    Object.assign(runtimeStatus, {
      state: "installed",
      installed: true,
      model_ready: false,
      message: null,
    });
    doc
      .querySelector("#model-recheck")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    await vi.waitFor(() => expect(doc.querySelector("#runtime-message").textContent).toBe(""));
    expect(doc.querySelector("#runtime-readiness-title").textContent).toContain(
      "除模型外，运行时已完整安装",
    );
  });

  // 模型改为用户自管后，UI 必须把"缺什么、放哪里"说清楚，并且不能让用户点到
  // 一个注定失败的启动按钮。
  it("points at the model folder and blocks start while the model is missing", async () => {
    const { dom, api } = await setup({
      state: "installed",
      installed: true,
      model_ready: false,
      model_missing: ["gpt.pth", "qwen0.6bemo4-merge/config.json"],
    });
    const doc = dom.window.document;

    await vi.waitFor(() => expect(doc.querySelector("#model-path").textContent).toContain("model"));
    const missing = doc.querySelector("#model-missing");
    expect(missing.classList.contains("hidden")).toBe(false);
    expect(missing.textContent).toContain("gpt.pth");
    expect(doc.querySelector("#runtime-start").disabled).toBe(true);
    // 自动下载依赖运行时里的 uv/Python，只在已部署时出现。
    expect(doc.querySelector("#model-download").classList.contains("hidden")).toBe(false);
    const readiness = doc.querySelector("#runtime-readiness");
    expect(readiness.classList.contains("hidden")).toBe(false);
    expect(doc.querySelector("#runtime-readiness-title").textContent).toContain(
      "除模型外，运行时已完整安装",
    );
    expect(doc.querySelector("#runtime-readiness-detail").textContent).toContain(
      "现在只需下载模型",
    );

    doc
      .querySelector("#model-open")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(api.worker.invoke).toHaveBeenCalledWith(
        "main",
        "runtime.open_model_dir",
        {},
        expect.anything(),
      ),
    );

    // 外链由宿主打开，UI 只传来源枚举名——不能让插件传任意 URL。
    doc
      .querySelector("#model-source-mirror")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await vi.waitFor(() =>
      expect(api.worker.invoke).toHaveBeenCalledWith(
        "main",
        "runtime.open_model_source",
        { source: "mirror" },
        expect.anything(),
      ),
    );
  });

  // 下载命令必须用宿主下发的仓库/revision/目录拼，UI 里不许再写一份 sha。
  it("copies a download command built from the host status", async () => {
    const writeText = vi.fn(async () => undefined);
    const { dom } = await setup({
      model_repo: "IndexTeam/IndexTTS-2",
      model_revision: "740dcaff396282ffb241903d150ac011cd4b1ede",
      model_dir: "C:\\runtime\\model",
    });
    Object.defineProperty(dom.window.navigator, "clipboard", { value: { writeText } });

    dom.window.document
      .querySelector("#model-copy-command")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const command = writeText.mock.calls[0][0];
    expect(command).toContain("hf download IndexTeam/IndexTTS-2");
    expect(command).toContain("--revision 740dcaff396282ffb241903d150ac011cd4b1ede");
    expect(command).toContain('--local-dir "C:\\runtime\\model"');
    expect(command).toContain("hf-mirror.com");
  });

  // 配置没完成就不该看到工作台：否则用户在一个注定失败的表单上折腾。
  it("keeps an unconfigured plugin on the setup page and opens the workspace once ready", async () => {
    const { dom } = await setup();
    const doc = dom.window.document;

    await vi.waitFor(() =>
      expect(doc.querySelector("#setup-view").classList.contains("hidden")).toBe(false),
    );
    expect(doc.querySelector("#main-view").classList.contains("hidden")).toBe(true);
    // 配置页里不该出现回工作台与齿轮这两个出口。
    expect(doc.querySelector("#back-to-main").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#open-setup").classList.contains("hidden")).toBe(true);

    const ready = await setup({ state: "installed", installed: true, model_ready: true });
    const readyDoc = ready.dom.window.document;
    await vi.waitFor(
      () => expect(readyDoc.querySelector("#main-view").classList.contains("hidden")).toBe(false),
      { timeout: 3000 },
    );
    expect(readyDoc.querySelector("#setup-view").classList.contains("hidden")).toBe(true);
    expect(readyDoc.querySelector("#open-setup").classList.contains("hidden")).toBe(false);
  });

  // 齿轮进配置页后必须待得住：轮询每 5s 一次，不"钉住"就会被弹回工作台。
  it("stays on the setup page after the gear is clicked", async () => {
    const { dom } = await setup({ state: "installed", installed: true, model_ready: true });
    const doc = dom.window.document;
    await vi.waitFor(
      () => expect(doc.querySelector("#main-view").classList.contains("hidden")).toBe(false),
      { timeout: 3000 },
    );

    doc
      .querySelector("#open-setup")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    expect(doc.querySelector("#setup-view").classList.contains("hidden")).toBe(false);
    expect(doc.querySelector("#back-to-main").classList.contains("hidden")).toBe(false);
    // 触发一次刷新，确认不会被路由弹回工作台。
    doc
      .querySelector("#model-recheck")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await new Promise((done) => setTimeout(done, 50));
    expect(doc.querySelector("#setup-view").classList.contains("hidden")).toBe(false);
  });

  it("preselects the recommended device and explains the trade-off", async () => {
    const { dom } = await setup({}, CPU_REPORT);
    const doc = dom.window.document;

    await vi.waitFor(() =>
      expect(doc.querySelector('input[name="runtime-device"][value="cpu"]').checked).toBe(true),
    );
    expect(doc.querySelector("#hardware-summary").textContent).toContain("8");
    expect(doc.querySelector("#hardware-reasons").textContent).toContain("NVIDIA");
    // 选回 GPU 要立刻说明后果，而不是等安装完才发现白装了 CUDA 依赖。
    const gpu = doc.querySelector('input[name="runtime-device"][value="gpu"]');
    gpu.checked = true;
    gpu.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(doc.querySelector("#device-note").textContent).toContain("CUDA");
  });

  // 设备偏好决定装哪个 torch 构建，必须在安装启动前落盘，否则这次安装用的是旧值。
  it("saves the device preference before starting the install", async () => {
    const { dom, api } = await setup({}, GPU_REPORT);
    const doc = dom.window.document;
    await vi.waitFor(() =>
      expect(doc.querySelector('input[name="runtime-device"][value="gpu"]').checked).toBe(true),
    );
    const cpu = doc.querySelector('input[name="runtime-device"][value="cpu"]');
    cpu.checked = true;
    cpu.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

    doc
      .querySelector("#runtime-install")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    await vi.waitFor(() => {
      const operations = api.worker.invoke.mock.calls.map(([, operation]) => operation);
      expect(operations).toContain("runtime.install");
      const saveAt = operations.indexOf("runtime.save_config");
      expect(saveAt).toBeGreaterThanOrEqual(0);
      expect(saveAt).toBeLessThan(operations.indexOf("runtime.install"));
    });
    expect(api.worker.invoke).toHaveBeenCalledWith(
      "main",
      "runtime.save_config",
      { mode: "local", device: "cpu" },
      expect.anything(),
    );
  });

  // 远程模式：令牌只往宿主送一次，既不回填到输入框也不进插件存储。
  it("saves a remote endpoint without keeping the token in the plugin", async () => {
    const { dom, api, values } = await setup();
    const doc = dom.window.document;
    doc.querySelector('input[name="runtime-mode"][value="remote"]').checked = true;
    doc
      .querySelector('input[name="runtime-mode"][value="remote"]')
      .dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    expect(doc.querySelector("#setup-remote").classList.contains("hidden")).toBe(false);
    expect(doc.querySelector("#setup-local").classList.contains("hidden")).toBe(true);

    doc.querySelector("#remote-url").value = "http://192.168.1.9:7861";
    doc.querySelector("#remote-token").value = "0123456789abcdef0123";
    doc
      .querySelector("#remote-save")
      .dispatchEvent(new dom.window.Event("click", { bubbles: true }));

    await vi.waitFor(() =>
      expect(api.worker.invoke).toHaveBeenCalledWith(
        "main",
        "runtime.save_config",
        {
          mode: "remote",
          device: "gpu",
          base_url: "http://192.168.1.9:7861",
          token: "0123456789abcdef0123",
        },
        expect.anything(),
      ),
    );
    await vi.waitFor(() => expect(doc.querySelector("#remote-token").value).toBe(""));
    expect(JSON.stringify([...values.entries()])).not.toContain("0123456789abcdef0123");
  });

  // 远程模式下本机没有进程可启停，也没有本地模型可缺。
  it("hides local runtime controls in remote mode", async () => {
    const { dom } = await setup({
      mode: "remote",
      base_url: "https://tts.example.com",
      remote_token_set: true,
      model_ready: true,
      model_missing: [],
    });
    const doc = dom.window.document;

    await vi.waitFor(() =>
      expect(doc.querySelector("#main-view").classList.contains("hidden")).toBe(false),
    );
    expect(doc.querySelector("#runtime-start").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#runtime-stop").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#runtime-uninstall").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#runtime-state").textContent).toContain("远程");
    expect(doc.querySelector("#runtime-readiness").classList.contains("hidden")).toBe(true);
  });

  it("enables start once every model file is in place", async () => {
    const { dom } = await setup({
      state: "installed",
      installed: true,
      model_ready: true,
      model_missing: [],
    });
    const doc = dom.window.document;

    await vi.waitFor(() => expect(doc.querySelector("#runtime-start").disabled).toBe(false));
    expect(doc.querySelector("#model-missing").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#model-download").classList.contains("hidden")).toBe(true);
    expect(doc.querySelector("#model-state").classList.contains("ready")).toBe(true);
    expect(doc.querySelector("#runtime-readiness-title").textContent).toContain(
      "运行时和模型均已就绪",
    );
  });

  // 明暗由宿主 SDK 设置 html[data-theme]，插件自己再写一份只会和宿主打架。
  it("leaves theme switching to the host SDK", async () => {
    const { dom, listeners } = await setup();
    const doc = dom.window.document;

    expect(listeners.has("host.theme_changed")).toBe(false);
    expect(doc.body.dataset.theme).toBeUndefined();
  });

  it("uses host theme component classes for controls", async () => {
    const { dom } = await setup();
    const doc = dom.window.document;

    expect([...doc.querySelector("#generate").classList]).toEqual(["se-btn", "se-btn--primary"]);
    expect([...doc.querySelector("#cancel").classList]).toEqual([
      "se-btn",
      "se-btn--secondary",
      "hidden",
    ]);
    expect([...doc.querySelector("#runtime-uninstall").classList]).toEqual([
      "se-btn",
      "se-btn--ghost",
      "text-button",
      "danger",
      "hidden",
    ]);
    for (const selector of ["#remote-url", "#remote-token", "#emotion-text", "#target-duration"]) {
      expect(doc.querySelector(selector).classList.contains("se-input")).toBe(true);
    }
    expect(doc.querySelector("#text").classList.contains("se-textarea")).toBe(true);
    expect(doc.querySelector("#rights-confirmed").classList.contains("se-checkbox")).toBe(true);
    // 外链按钮要像链接，素材行按钮要像列表项，这两类有意不套 .se-btn。
    const plainButtons = "button:not(.link-button):not(.library-use):not(.library-delete)";
    for (const button of doc.querySelectorAll(plainButtons)) {
      expect(button.classList.contains("se-btn")).toBe(true);
    }
  });
});
