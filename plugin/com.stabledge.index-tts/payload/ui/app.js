const elements = {
  setupView: document.querySelector("#setup-view"),
  loadingView: document.querySelector("#loading-view"),
  loadingSpinner: document.querySelector("#loading-spinner"),
  loadingTitle: document.querySelector("#loading-title"),
  loadingDetail: document.querySelector("#loading-detail"),
  loadingError: document.querySelector("#loading-error"),
  loadingActions: document.querySelector("#loading-actions"),
  loadingRetry: document.querySelector("#loading-retry"),
  loadingOpenSetup: document.querySelector("#loading-open-setup"),
  mainView: document.querySelector("#main-view"),
  openSetup: document.querySelector("#open-setup"),
  backToMain: document.querySelector("#back-to-main"),
  setupLocal: document.querySelector("#setup-local"),
  setupRemote: document.querySelector("#setup-remote"),
  hardwareSummary: document.querySelector("#hardware-summary"),
  hardwareReasons: document.querySelector("#hardware-reasons"),
  hardwareRefresh: document.querySelector("#hardware-refresh"),
  deviceNote: document.querySelector("#device-note"),
  remoteUrl: document.querySelector("#remote-url"),
  remoteToken: document.querySelector("#remote-token"),
  remoteTokenHint: document.querySelector("#remote-token-hint"),
  remoteSave: document.querySelector("#remote-save"),
  remoteClear: document.querySelector("#remote-clear"),
  serviceBadge: document.querySelector("#service-badge"),
  runtimeState: document.querySelector("#runtime-state"),
  runtimeUsage: document.querySelector("#runtime-usage"),
  runtimePhase: document.querySelector("#runtime-phase"),
  runtimeMeterFill: document.querySelector("#runtime-meter-fill"),
  runtimeMessage: document.querySelector("#runtime-message"),
  runtimeStall: document.querySelector("#runtime-stall"),
  runtimeProgress: document.querySelector("#runtime-progress"),
  runtimeLog: document.querySelector("#runtime-log"),
  runtimeLogBody: document.querySelector("#runtime-log-body"),
  runtimeLogCopy: document.querySelector("#runtime-log-copy"),
  runtimeInstall: document.querySelector("#runtime-install"),
  runtimeReadiness: document.querySelector("#runtime-readiness"),
  runtimeReadinessTitle: document.querySelector("#runtime-readiness-title"),
  runtimeReadinessDetail: document.querySelector("#runtime-readiness-detail"),
  modelState: document.querySelector("#model-state"),
  modelPath: document.querySelector("#model-path"),
  modelMissing: document.querySelector("#model-missing"),
  modelSourceMirror: document.querySelector("#model-source-mirror"),
  modelSourceHf: document.querySelector("#model-source-hf"),
  modelSourceModelScope: document.querySelector("#model-source-modelscope"),
  modelCopyCommand: document.querySelector("#model-copy-command"),
  modelOpen: document.querySelector("#model-open"),
  modelRecheck: document.querySelector("#model-recheck"),
  modelDownload: document.querySelector("#model-download"),
  runtimeStart: document.querySelector("#runtime-start"),
  runtimeStop: document.querySelector("#runtime-stop"),
  runtimeCancel: document.querySelector("#runtime-cancel"),
  runtimeUninstall: document.querySelector("#runtime-uninstall"),
  libraryCount: document.querySelector("#library-count"),
  speakerLibrary: document.querySelector("#speaker-library"),
  speakerLibraryEmpty: document.querySelector("#speaker-library-empty"),
  emotionLibrary: document.querySelector("#emotion-library"),
  emotionLibraryEmpty: document.querySelector("#emotion-library-empty"),
  saveSpeaker: document.querySelector("#save-speaker"),
  saveEmotion: document.querySelector("#save-emotion"),
  speakerSelection: document.querySelector("#speaker-selection"),
  emotionSelection: document.querySelector("#emotion-selection"),
  text: document.querySelector("#text"),
  textCount: document.querySelector("#text-count"),
  speakerAudio: document.querySelector("#speaker-audio"),
  rightsConfirmed: document.querySelector("#rights-confirmed"),
  emotionAudioField: document.querySelector("#emotion-audio-field"),
  emotionAudio: document.querySelector("#emotion-audio"),
  emotionTextField: document.querySelector("#emotion-text-field"),
  emotionText: document.querySelector("#emotion-text"),
  emotionWeight: document.querySelector("#emotion-weight"),
  emotionWeightValue: document.querySelector("#emotion-weight-value"),
  targetDuration: document.querySelector("#target-duration"),
  generate: document.querySelector("#generate"),
  cancel: document.querySelector("#cancel"),
  status: document.querySelector("#status"),
  emptyResult: document.querySelector("#empty-result"),
  audioResult: document.querySelector("#audio-result"),
  audioPlayer: document.querySelector("#audio-player"),
  resultMeta: document.querySelector("#result-meta"),
  download: document.querySelector("#download"),
  downloadText: document.querySelector("#download-text"),
  clearResult: document.querySelector("#clear-result"),
};

const state = {
  version: 0,
  locale: "zh-CN",
  connected: false,
  service: null,
  // "setup" | "loading" | "main"。null 表示还没拿到首次状态，此时视图都不显示，
  // 避免先闪一下工作台再跳回配置页。
  view: null,
  // 用户在配置页手动点了齿轮：此时即便配置齐备也不自动跳回工作台。
  viewPinned: false,
  // 打开插件后的自动启动：idle → booting → ready | failed。
  // ready 后用户手动停止服务不会再次强制进加载页。
  boot: "idle",
  bootPromise: null,
  bootToken: 0,
  hardware: null,
  // 用户是否手动动过运行设备：动过就不再被硬件推荐或宿主状态覆盖。
  deviceTouched: false,
  controller: null,
  resultUrl: null,
  result: null,
  resultText: "",
  persistTimer: null,
  runtime: null,
  runtimePoll: null,
  runtimeRequestInFlight: false,
  lastPublishedSnapshot: null,
  publishTokens: 0,
  publishRefillAt: 0,
  publishTimer: null,
  library: { voices: [], emotions: [] },
  selectedSpeaker: null,
  selectedEmotion: null,
};

const RUNTIME_POLL_INTERVAL_MS = 5000;
// 超过这个时长没有字节增长就提示用户；宿主自己在 5 分钟处会杀掉子进程重试。
const STALL_WARN_MS = 90_000;
const LOG_TAIL_LINES = 60;
const LIBRARY_STORAGE_KEY = "reference-library-v1";
const MAX_LIBRARY_ITEMS_PER_KIND = 24;

function t(key, fallback) {
  return window.stabledgePlugin?.i18n?.t(key, fallback) ?? fallback;
}

function selectedEmotionMode() {
  return document.querySelector('input[name="emotion-mode"]:checked')?.value ?? "speaker";
}

function selectEmotionMode(mode) {
  const input = document.querySelector(`input[name="emotion-mode"][value="${mode}"]`);
  if (input) input.checked = true;
  renderEmotionMode();
}

function renderEmotionMode() {
  const mode = selectedEmotionMode();
  elements.emotionAudioField.classList.toggle("hidden", mode !== "audio");
  elements.emotionTextField.classList.toggle("hidden", mode !== "text");
}

function setStatus(message, tone = "") {
  elements.status.textContent = message;
  elements.status.className = `status ${tone}`.trim();
}

// 配置页的单行提示。本地产生的提示（保存结果、错误）记成 sticky，否则下一次
// 5 秒轮询就会把它擦掉，用户根本来不及读。宿主自己带的 message 优先级更高。
function setSetupMessage(message, tone = "") {
  state.setupMessage = message ? { message, tone } : null;
  elements.runtimeMessage.textContent = message;
  elements.runtimeMessage.className = `status ${tone}`.trim();
}

// 宿主的安装阶段消息只属于当前状态快照，不能写入 sticky 状态；否则安装完成后
// status.message 变回 null，页面底部仍会永久显示“正在安装…”。
function renderSetupMessage(hostMessage) {
  const current = hostMessage
    ? { message: hostMessage, tone: "" }
    : (state.setupMessage ?? { message: "", tone: "" });
  elements.runtimeMessage.textContent = current.message;
  elements.runtimeMessage.className = `status ${current.tone}`.trim();
}

function selectedMode() {
  return document.querySelector('input[name="runtime-mode"]:checked')?.value ?? "local";
}

function selectedDevice() {
  return document.querySelector('input[name="runtime-device"]:checked')?.value ?? "gpu";
}

function selectRadio(name, value) {
  const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (input) input.checked = true;
}

// 配置是否齐备。两种模式的"齐备"含义完全不同，这是决定停在配置页还是工作台的
// 唯一依据，因此只看宿主给的事实，不看 UI 上的临时选择。
function isConfigured(status) {
  if (!status) return false;
  if (status.mode === "remote") {
    return Boolean(status.base_url) && status.remote_token_set === true;
  }
  return status.installed === true && status.model_ready === true;
}

function setView(view) {
  state.view = view;
  elements.setupView.classList.toggle("hidden", view !== "setup");
  elements.loadingView.classList.toggle("hidden", view !== "loading");
  elements.mainView.classList.toggle("hidden", view !== "main");
  // 加载页也保留齿轮，失败时可以进配置；配置页本身不再显示。
  elements.openSetup.classList.toggle("hidden", view === "setup");
}

function renderLoading(errorMessage = "") {
  const failed = Boolean(errorMessage) || state.boot === "failed";
  const remote = state.runtime?.mode === "remote";
  elements.loadingSpinner.classList.toggle("is-idle", failed);
  elements.loadingTitle.textContent = failed
    ? t("loading.failed", "启动失败。可重试，或打开配置检查部署与模型。")
    : t("loading.title", "正在启动 IndexTTS");
  elements.loadingDetail.textContent = remote
    ? t("loading.remote", "正在连接已配置的远程服务…")
    : state.runtime?.running || state.runtime?.state === "starting"
      ? t("loading.connecting", "正在连接服务…")
      : t("loading.detail", "正在加载模型并启动本地服务，首次可能需要数十秒…");
  elements.loadingError.textContent = errorMessage || "";
  elements.loadingError.classList.toggle("hidden", !errorMessage);
  elements.loadingActions.classList.toggle("hidden", !failed);
}

function renderMode() {
  const remote = selectedMode() === "remote";
  elements.setupLocal.classList.toggle("hidden", remote);
  elements.setupRemote.classList.toggle("hidden", !remote);
}

function renderHardware(report) {
  state.hardware = report;
  if (!report) return;
  const gpu = report.gpus?.[0];
  elements.hardwareSummary.textContent = gpu
    ? `${gpu.name} · ${(Number(gpu.vram_mib) / 1024).toFixed(1)} GiB · ${report.cpu_threads} ${t("hardware.threads", "线程")}`
    : `${t("hardware.noGpu", "未检测到可用显卡")} · ${report.cpu_threads} ${t("hardware.threads", "线程")}`;
  elements.hardwareReasons.replaceChildren(
    ...(report.reasons ?? []).map((reason) => {
      const item = document.createElement("li");
      item.textContent = reason;
      return item;
    }),
  );
  // 只在用户还没做过选择时按推荐预选；已部署后也不再动，避免把用户装好的那次
  // 选择改掉（改了会让"重装才生效"的提示对不上）。
  if (!state.runtime?.installed && !state.deviceTouched) {
    selectRadio("runtime-device", report.recommended);
  }
  renderDeviceNote();
}

// 选择与推荐不一致时说清后果：这是"装 6.88 GiB CUDA 依赖还是几百 MB"的决定。
function renderDeviceNote() {
  const device = selectedDevice();
  const recommended = state.hardware?.recommended;
  const installed = state.runtime?.installed === true;
  let note = "";
  if (device === "gpu" && recommended === "cpu") {
    note = t(
      "hardware.gpuUnavailable",
      "这台机器未检测到可用的 NVIDIA 显卡，选 GPU 会多装约 6.7 GB 的 CUDA 依赖且很可能仍然跑在 CPU 上。",
    );
  } else if (device === "cpu" && recommended === "gpu") {
    note = t("hardware.cpuSlower", "这台机器有可用显卡；选 CPU 会明显更慢，但能省下约 6.7 GB。");
  }
  if (installed) {
    const reinstall = t("hardware.reinstallRequired", "改变运行设备需卸载后重新部署才会生效。");
    note = note ? `${note} ${reinstall}` : reinstall;
  }
  elements.deviceNote.textContent = note;
}

async function refreshHardware() {
  try {
    renderHardware(await runtimeInvoke("runtime.hardware", {}, 30_000));
  } catch {
    elements.hardwareSummary.textContent = t(
      "hardware.failed",
      "硬件检测失败，可手动选择运行设备。",
    );
  }
}

function renderSetup(status) {
  const remote = status.mode === "remote";
  selectRadio("runtime-mode", status.mode || "local");
  if (!state.deviceTouched) selectRadio("runtime-device", status.device || "gpu");
  renderMode();
  // 地址只在用户没在编辑时回填，免得每次轮询把正在输入的内容冲掉。
  if (document.activeElement !== elements.remoteUrl) {
    elements.remoteUrl.value = status.base_url || "";
  }
  elements.remoteTokenHint.textContent = status.remote_token_set
    ? t("remote.tokenSaved", "已保存令牌；留空即保留原令牌。")
    : t(
        "remote.tokenHint",
        "至少 16 个字符。令牌存入系统凭据库，不写入配置文件，也不会下发给插件。",
      );
  elements.remoteClear.classList.toggle("hidden", !remote || !status.remote_token_set);
  elements.backToMain.classList.toggle("hidden", !isConfigured(status));
}

function setConnected(connected, service = null) {
  state.connected = connected;
  state.service = connected ? service : null;
  elements.serviceBadge.classList.toggle("connected", connected);
  elements.serviceBadge.classList.toggle("disconnected", !connected);
  elements.serviceBadge.textContent = connected
    ? t("service.connected", "已连接")
    : t("service.disconnected", "未连接");
  elements.generate.disabled = !connected;
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(0)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

async function runtimeInvoke(operation, input = {}, timeoutMs = 120_000) {
  const response = await window.stabledgePlugin.worker.invoke("main", operation, input, {
    timeout_ms: timeoutMs,
  });
  return response.output;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

// 阶段行：阶段名 · 已进行 mm:ss · 速率。速率是唯一不依赖解析上游输出的
// "还活着"证据，因此即使进度行缺失也要显示它。
function phaseLabel(status) {
  const parts = [status.phase || "—"];
  if (Number.isFinite(status.phase_elapsed_ms)) {
    parts.push(`${t("runtime.elapsed", "已进行")} ${formatDuration(status.phase_elapsed_ms)}`);
  }
  if (Number.isFinite(status.rate_bytes_per_sec) && status.rate_bytes_per_sec > 0) {
    parts.push(`${formatBytes(status.rate_bytes_per_sec)}/s`);
  }
  return parts.join(" · ");
}

function renderStall(status) {
  const stalled = Number(status.stalled_ms);
  const show = Number.isFinite(stalled) && stalled >= STALL_WARN_MS;
  elements.runtimeStall.classList.toggle("hidden", !show);
  if (!show) return;
  // 只有模型下载挂了看门狗会自动重启；其它阶段靠工具自身的低速中止报错退出，
  // 提示必须分开说，否则用户会等一个不会发生的自动重启。
  const hint =
    status.phase === "model"
      ? t("runtime.stalledHintModel", "；超过 5 分钟将自动重启下载，已下载部分会续传。")
      : t("runtime.stalledHintOther", "；若长时间无进展，可取消后重试。");
  elements.runtimeStall.textContent = `${t("runtime.stalled", "已无进度")} ${formatDuration(stalled)}${hint}`;
}

// 模型由用户自己放进目录，宿主无从得到通知，只能每次快照重新判定。
function renderModel(status) {
  const ready = status.model_ready === true;
  const missing = Array.isArray(status.model_missing) ? status.model_missing : [];
  const busy = ["installing", "cancelling"].includes(status.state);
  elements.modelPath.textContent = status.model_dir || "—";
  elements.modelState.textContent = ready
    ? t("model.ready", "已就绪")
    : t("model.missingCount", "待放置");
  elements.modelState.classList.toggle("ready", ready);
  elements.modelMissing.classList.toggle("hidden", ready || missing.length === 0);
  if (!ready && missing.length > 0) {
    elements.modelMissing.textContent = `${t("model.missingLabel", "缺少")}: ${missing.join("、")}`;
  }
  elements.modelRecheck.classList.toggle("hidden", ready || busy);
  // 自动下载要用运行时里的 uv 与 Python，装好之后才有意义。
  elements.modelDownload.classList.toggle("hidden", ready || busy || !status.installed);
}

function renderRuntimeReadiness(status) {
  const hidden =
    status.mode === "remote" ||
    status.installed !== true ||
    ["installing", "cancelling", "cancelled", "failed"].includes(status.state);
  elements.runtimeReadiness.classList.toggle("hidden", hidden);
  if (hidden) return;

  if (status.model_ready === true) {
    elements.runtimeReadinessTitle.textContent = t(
      "runtime.readiness.allReadyTitle",
      "运行时和模型均已就绪",
    );
    elements.runtimeReadinessDetail.textContent = t(
      "runtime.readiness.allReadyDetail",
      "源码、独立 Python 环境、依赖、伴随服务和模型均已通过检查，可以启动服务。",
    );
  } else {
    elements.runtimeReadinessTitle.textContent = t(
      "runtime.readiness.runtimeReadyTitle",
      "除模型外，运行时已完整安装",
    );
    elements.runtimeReadinessDetail.textContent = t(
      "runtime.readiness.runtimeReadyDetail",
      "源码、独立 Python 环境、依赖和伴随服务均已通过检查。现在只需下载模型并放入下方文件夹。",
    );
  }
}

// 远程模式的"就绪"只能由对端的 /v1/health 回答，本地没有进程可查。
async function refreshHealth(status) {
  if (!status.running && status.mode !== "remote") return;
  try {
    const health = await runtimeInvoke("runtime.health", {}, 30_000);
    state.service = health;
    setConnected(health.status === "ready", health);
  } catch {
    setConnected(false);
    if (status.state === "starting") scheduleRuntimeRefresh();
  }
}

function renderRuntime(status) {
  state.runtime = status;
  const remote = status.mode === "remote";
  const busy = ["installing", "cancelling"].includes(status.state);
  const ratio = status.budget_bytes > 0 ? Math.min(1, status.used_bytes / status.budget_bytes) : 0;
  elements.runtimeMeterFill.style.width = `${(ratio * 100).toFixed(1)}%`;
  elements.runtimeUsage.textContent = `${formatBytes(status.used_bytes)} / ${formatBytes(status.budget_bytes)}`;
  elements.runtimePhase.textContent = busy ? phaseLabel(status) : status.phase || "—";
  // 远程模式下本地 state 恒为 not_installed，直接显示成"远程"更贴近事实。
  elements.runtimeState.textContent = remote
    ? t("runtime.state.remote", "远程服务")
    : t(`runtime.state.${status.state}`, status.state);
  renderSetupMessage(status.message);
  elements.runtimeProgress.textContent = status.progress || "";
  elements.runtimeProgress.classList.toggle("hidden", !status.progress);
  renderStall(status);
  renderModel(status);
  renderRuntimeReadiness(status);
  renderSetup(status);
  renderDeviceNote();
  // 日志面板在安装期间与失败后可见——失败后最需要看日志。
  elements.runtimeLog.classList.toggle("hidden", !busy && status.state !== "failed");
  elements.runtimeInstall.classList.toggle("hidden", status.installed || busy);
  // 启停只对本地运行时有意义：远程服务的生命周期不在这台机器上。
  elements.runtimeStart.classList.toggle(
    "hidden",
    remote || !status.installed || status.running || busy,
  );
  // 模型缺失时启动必然失败：留着按钮但禁用，配置页的模型面板已经说明缺什么。
  elements.runtimeStart.disabled = !status.model_ready;
  elements.runtimeStop.classList.toggle("hidden", remote || !status.running);
  elements.runtimeCancel.classList.toggle("hidden", !busy);
  elements.runtimeUninstall.classList.toggle("hidden", remote || !status.installed || busy);
  if (!remote && !status.running) setConnected(false);
  routeView(status);
}

// 未配置 → 配置页；配置齐备后打开插件先进加载页并自动启动；就绪后进工作台。
// 用户点齿轮钉住配置页时不抢路由；自动启动失败则留在加载页给出重试。
function routeView(status) {
  const configured = isConfigured(status);
  if (!configured) {
    state.viewPinned = false;
    state.boot = "idle";
    if (state.view !== "setup") setView("setup");
    return;
  }
  if (state.viewPinned && state.view === "setup") return;

  if (state.connected) {
    state.boot = "ready";
    if (state.view !== "main") setView("main");
    return;
  }

  if (state.boot === "booting" || status.state === "starting") {
    if (state.view !== "loading") setView("loading");
    renderLoading();
    return;
  }

  if (state.boot === "failed") {
    if (state.view !== "loading") setView("loading");
    return;
  }

  // 配置齐备但尚未发起自动启动（首次打开）：先落到加载页，由 beginBoot 接手。
  if (state.boot === "idle" && state.view !== "main") {
    if (state.view !== "loading") setView("loading");
    renderLoading();
  }
}

async function waitUntilConnected(bootToken, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.bootToken !== bootToken || state.boot !== "booting") return;
    if (state.connected) return;
    if (state.runtime?.state === "failed") {
      throw new Error(
        state.runtime.message ||
          t("loading.failed", "启动失败。可重试，或打开配置检查部署与模型。"),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await refreshRuntime().catch(() => {});
  }
  if (!state.connected) {
    throw new Error(t("loading.failed", "启动失败。可重试，或打开配置检查部署与模型。"));
  }
}

async function beginBoot({ force = false } = {}) {
  if (state.bootPromise) {
    if (!force) return state.bootPromise;
    // 作废上一轮等待，再按最新状态重试。
    state.bootToken += 1;
    state.boot = "idle";
    await state.bootPromise.catch(() => {});
  }
  if (state.viewPinned) return;
  if (state.connected && !force) {
    state.boot = "ready";
    setView("main");
    return;
  }
  if (state.boot === "booting" && !force) return;

  const bootToken = state.bootToken + 1;
  state.bootToken = bootToken;
  state.boot = "booting";
  setView("loading");
  renderLoading();

  state.bootPromise = (async () => {
    try {
      if (force || !state.runtime) await refreshRuntime();
      if (state.bootToken !== bootToken) return;
      const status = state.runtime;
      if (!status || !isConfigured(status)) {
        state.boot = "idle";
        setView("setup");
        return;
      }

      if (status.mode === "remote") {
        await refreshHealth(status);
      } else if (!status.running) {
        setSetupMessage("");
        const next = await runtimeInvoke("runtime.start", {}, 180_000);
        if (state.bootToken !== bootToken) return;
        if (next && typeof next === "object" && "state" in next) renderRuntime(next);
        await refreshRuntime();
      } else {
        await refreshHealth(status);
      }

      if (state.bootToken !== bootToken) return;
      if (!state.connected) await waitUntilConnected(bootToken);
      if (state.bootToken !== bootToken) return;
      if (!state.connected) {
        throw new Error(t("loading.failed", "启动失败。可重试，或打开配置检查部署与模型。"));
      }
      state.boot = "ready";
      if (!state.viewPinned) setView("main");
    } catch (error) {
      if (state.bootToken !== bootToken) return;
      state.boot = "failed";
      renderLoading(error.message || String(error));
    } finally {
      if (state.bootToken === bootToken) state.bootPromise = null;
    }
  })();

  return state.bootPromise;
}

function scheduleRuntimeRefresh(delayMs = RUNTIME_POLL_INTERVAL_MS) {
  clearTimeout(state.runtimePoll);
  if (document.visibilityState === "hidden") return;
  state.runtimePoll = setTimeout(() => void refreshRuntime().catch(showRuntimeError), delayMs);
}

async function refreshRuntime() {
  if (state.runtimeRequestInFlight) return;
  state.runtimeRequestInFlight = true;
  try {
    const status = await runtimeInvoke("runtime.status");
    renderRuntime(status);
    clearTimeout(state.runtimePoll);
    if (["installing", "cancelling", "starting"].includes(status.state)) {
      scheduleRuntimeRefresh();
    }
    await refreshHealth(status);
    // 日志只在面板展开时拉取：它每 5s 都在变，无条件拉取纯属浪费，也不该
    // 进上下文快照（会把 context.publish 的去重和限流打穿）。
    if (elements.runtimeLog.open) await refreshLog().catch(() => {});
    // 发布上下文失败（例如限流）不影响运行时状态的展示与轮询。
    await publish().catch(() => {});
  } finally {
    state.runtimeRequestInFlight = false;
  }
}

async function refreshLog() {
  const result = await runtimeInvoke("runtime.log_tail", { limit: LOG_TAIL_LINES }, 15_000);
  const lines = Array.isArray(result?.lines) ? result.lines : [];
  const body = elements.runtimeLogBody;
  // 只有原本已经贴在底部时才自动滚动，避免用户往上翻看时被拽回去。
  const pinned = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
  body.textContent = lines.length ? lines.join("\n") : t("runtime.logEmpty", "暂无日志");
  if (pinned) body.scrollTop = body.scrollHeight;
}

function showRuntimeError(error) {
  setSetupMessage(error.message || String(error), "error");
}

async function runtimeAction(operation, input = {}) {
  try {
    setSetupMessage("");
    const status = await runtimeInvoke(operation, input);
    if (status && typeof status === "object" && "state" in status) renderRuntime(status);
    await refreshRuntime();
  } catch (error) {
    showRuntimeError(error);
  }
}

function validateRequest() {
  if (!elements.text.value.trim()) throw new Error(t("error.missingText", "请输入合成文本。"));
  if (!elements.speakerAudio.files?.[0] && !state.selectedSpeaker) {
    throw new Error(t("error.missingSpeaker", "请选择音色参考音频。"));
  }
  // 授权勾选为强制确认（默认勾选且禁用）；仍做防御性检查，防止 HTML 被改。
  if (!elements.rightsConfirmed.checked) {
    elements.rightsConfirmed.checked = true;
  }
  const mode = selectedEmotionMode();
  if (mode === "audio" && !elements.emotionAudio.files?.[0] && !state.selectedEmotion) {
    throw new Error(t("error.missingEmotionAudio", "当前情感模式需要情感参考音频。"));
  }
  if (mode === "text" && !elements.emotionText.value.trim()) {
    throw new Error(t("error.missingEmotionText", "当前情感模式需要情感描述。"));
  }
}

async function uploadFile(file) {
  const extension = file.name.split(".").pop()?.toLowerCase();
  const mediaType =
    {
      wav: "audio/wav",
      mp3: "audio/mpeg",
      flac: "audio/flac",
      ogg: "audio/ogg",
      m4a: "audio/mp4",
      mp4: "audio/mp4",
    }[extension] || file.type;
  return window.stabledgePlugin.storage.blob.put(file, {
    media_type: mediaType || "audio/wav",
    filename: file.name,
  });
}

function libraryItems(kind) {
  return kind === "voice" ? state.library.voices : state.library.emotions;
}

function selectedLibraryItem(kind) {
  return kind === "voice" ? state.selectedSpeaker : state.selectedEmotion;
}

function setSelectedLibraryItem(kind, item) {
  if (kind === "voice") {
    state.selectedSpeaker = item;
    elements.speakerAudio.value = "";
  } else {
    state.selectedEmotion = item;
    elements.emotionAudio.value = "";
    selectEmotionMode("audio");
  }
  renderLibrary();
  schedulePersist();
  void publish();
}

function libraryItemLabel(item) {
  const date = new Date(item.created_at);
  return `${item.filename} · ${date.toLocaleDateString(state.locale)}`;
}

function renderLibraryList(kind, container, emptyElement) {
  const items = libraryItems(kind);
  const selected = selectedLibraryItem(kind);
  container.replaceChildren();
  emptyElement.classList.toggle("hidden", items.length > 0);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = `library-item${selected?.id === item.id ? " active" : ""}`;
    const use = document.createElement("button");
    use.type = "button";
    use.className = "library-use";
    const name = document.createElement("span");
    name.className = "library-item-name";
    name.textContent = item.name;
    const meta = document.createElement("span");
    meta.className = "library-item-meta";
    meta.textContent = libraryItemLabel(item);
    use.append(name, meta);
    use.addEventListener("click", () => setSelectedLibraryItem(kind, item));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "library-delete";
    remove.title = t("library.remove", "从常用素材中移除");
    remove.textContent = "×";
    remove.addEventListener("click", async () => {
      const next = items.filter((candidate) => candidate.id !== item.id);
      if (kind === "voice") {
        state.library.voices = next;
        if (state.selectedSpeaker?.id === item.id) state.selectedSpeaker = null;
      } else {
        state.library.emotions = next;
        if (state.selectedEmotion?.id === item.id) state.selectedEmotion = null;
      }
      await window.stabledgePlugin.storage.blob.delete(item.blob_id).catch(() => {});
      await persistLibrary();
      renderLibrary();
      await publish();
    });
    row.append(use, remove);
    container.append(row);
  }
}

function renderLibrary() {
  renderLibraryList("voice", elements.speakerLibrary, elements.speakerLibraryEmpty);
  renderLibraryList("emotion", elements.emotionLibrary, elements.emotionLibraryEmpty);
  elements.libraryCount.textContent = String(
    state.library.voices.length + state.library.emotions.length,
  );
  elements.speakerSelection.textContent = state.selectedSpeaker
    ? `${t("library.using", "正在使用")}: ${state.selectedSpeaker.name}`
    : "";
  elements.speakerSelection.classList.toggle("hidden", !state.selectedSpeaker);
  elements.emotionSelection.textContent = state.selectedEmotion
    ? `${t("library.using", "正在使用")}: ${state.selectedEmotion.name}`
    : "";
  elements.emotionSelection.classList.toggle("hidden", !state.selectedEmotion);
}

async function persistLibrary() {
  await window.stabledgePlugin.storage.set(LIBRARY_STORAGE_KEY, state.library);
}

async function loadLibrary() {
  const stored = (await window.stabledgePlugin.storage.get(LIBRARY_STORAGE_KEY)) ?? {};
  state.library = {
    voices: Array.isArray(stored.voices) ? stored.voices : [],
    emotions: Array.isArray(stored.emotions) ? stored.emotions : [],
  };
  renderLibrary();
}

// 宿主摆渡的拖放文件（host.files_dropped）：字节已在本插件 blob 存储里，这里
// 只收编目录——全部加入音色素材库，第一个自动设为当前音色参考。
async function handleDroppedFiles(files) {
  const accepted = (Array.isArray(files) ? files : []).filter((file) => file?.blob_id);
  if (accepted.length === 0) return;
  const items = accepted.map((file) => ({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: String(file.filename ?? "audio")
      .replace(/\.[^.]+$/, "")
      .slice(0, 60),
    filename: file.filename ?? "audio.wav",
    media_type: file.media_type || "audio/wav",
    blob_id: file.blob_id,
    created_at: new Date().toISOString(),
  }));
  state.library.voices.unshift(...items);
  const removed = state.library.voices.splice(MAX_LIBRARY_ITEMS_PER_KIND);
  await Promise.all(
    removed.map((entry) =>
      window.stabledgePlugin.storage.blob.delete(entry.blob_id).catch(() => {}),
    ),
  );
  await persistLibrary();
  setSelectedLibraryItem("voice", items[0]);
  setStatus(t("library.dropReceived", "已把拖入的音频加入常用音色素材。"), "success");
}

async function saveCurrentReference(kind) {
  const file =
    kind === "voice" ? elements.speakerAudio.files?.[0] : elements.emotionAudio.files?.[0];
  if (!file) {
    throw new Error(
      kind === "voice"
        ? t("library.chooseVoice", "请先选择一段音色参考音频。")
        : t("library.chooseEmotion", "请先选择一段情感参考音频。"),
    );
  }
  // 沙箱 iframe（无 allow-modals）会静默忽略 window.prompt 并返回 null，不能
  // 用弹窗起名：直接用文件名命名，与拖拽入库的行为保持一致。
  const name = file.name.replace(/\.[^.]+$/, "").trim() || "reference";
  const blob = await uploadFile(file);
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: name.slice(0, 60),
    filename: file.name,
    media_type: file.type || "audio/wav",
    blob_id: blob.blob_id,
    created_at: new Date().toISOString(),
  };
  const items = libraryItems(kind);
  items.unshift(item);
  const removed = items.splice(MAX_LIBRARY_ITEMS_PER_KIND);
  await Promise.all(
    removed.map((entry) =>
      window.stabledgePlugin.storage.blob.delete(entry.blob_id).catch(() => {}),
    ),
  );
  await persistLibrary();
  setSelectedLibraryItem(kind, item);
  setStatus(t("library.saved", "已保存到常用素材。"), "success");
}

// 字段名与 plugin.json 的 ai_runtime.endpoints.requests.synthesize 一一对应：宿主
// 只转发那里声明过的键，这里多写的会被丢掉，少写的（必填项）会被拒绝。
function synthesisInput(speakerBlob, emotionBlob) {
  const duration = Number(elements.targetDuration.value);
  return {
    name: "synthesize",
    fields: {
      text: elements.text.value.trim(),
      rights_confirmed: elements.rightsConfirmed.checked,
      emotion_mode: selectedEmotionMode(),
      emotion_text: selectedEmotionMode() === "text" ? elements.emotionText.value.trim() : null,
      emotion_alpha: Number(elements.emotionWeight.value),
      target_duration_seconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    },
    blobs: {
      speaker_audio: speakerBlob.blob_id,
      emotion_audio: emotionBlob?.blob_id ?? null,
    },
  };
}

function clearAudioResult() {
  const blobId = state.result?.blob_id;
  if (blobId) {
    void window.stabledgePlugin?.storage.blob.delete(blobId).catch(() => {});
  }
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = null;
  state.result = null;
  state.resultText = "";
  elements.audioPlayer.removeAttribute("src");
  elements.download.removeAttribute("href");
  elements.downloadText.removeAttribute("href");
  elements.resultMeta.replaceChildren();
  elements.emptyResult.classList.remove("hidden");
  elements.audioResult.classList.add("hidden");
}

function metaRow(label, value) {
  const term = document.createElement("dt");
  term.textContent = label;
  const description = document.createElement("dd");
  description.textContent = value;
  return [term, description];
}

function showAudioResult(result, request) {
  clearAudioResult();
  // 响应头由清单的 response.headers 白名单决定，宿主原样回传，语义由插件自己解读。
  const headers = result.headers ?? {};
  const duration = Number(headers["x-indextts-duration-seconds"] || 0);
  const generationMs = Number(headers["x-indextts-generation-ms"] || 0);
  const durationMode = headers["x-indextts-duration-mode"] || "natural";
  const generatedAt = new Date().toISOString();
  state.result = {
    duration_seconds: duration || null,
    generation_ms: generationMs || null,
    duration_mode: durationMode,
    blob_id: result.blob.blob_id,
    generated_at: generatedAt,
  };
  // 音频与文本按同一文件名词干成对导出：indextts-<时间戳>.wav / .txt。
  const stem = `indextts-${generatedAt.replaceAll(":", "-")}`;
  elements.audioPlayer.src = result.blob.src;
  elements.download.href = result.blob.src;
  elements.download.download = `${stem}.wav`;
  state.resultText = String(request?.text ?? "");
  const textLines = [
    state.resultText,
    "",
    "---",
    `emotion_mode: ${request?.emotion_mode ?? "speaker"}`,
    ...(request?.emotion_text ? [`emotion_text: ${request.emotion_text}`] : []),
    `emotion_alpha: ${request?.emotion_alpha ?? ""}`,
    ...(request?.target_duration_seconds
      ? [`target_duration_seconds: ${request.target_duration_seconds}`]
      : []),
    ...(duration ? [`duration_seconds: ${duration.toFixed(2)}`] : []),
    `generated_at: ${generatedAt}`,
  ];
  state.resultUrl = URL.createObjectURL(
    new Blob([textLines.join("\n")], { type: "text/plain;charset=utf-8" }),
  );
  elements.downloadText.href = state.resultUrl;
  elements.downloadText.download = `${stem}.txt`;
  const rows = [
    ...metaRow("Duration", duration ? `${duration.toFixed(2)} s` : "—"),
    ...metaRow("Generation", generationMs ? `${(generationMs / 1000).toFixed(1)} s` : "—"),
    ...metaRow("Mode", durationMode),
    ...metaRow("Size", `${(Number(result.blob.size_bytes) / 1024 / 1024).toFixed(2)} MiB`),
  ];
  elements.resultMeta.replaceChildren(...rows);
  elements.emptyResult.classList.add("hidden");
  elements.audioResult.classList.remove("hidden");
}

async function generate() {
  const temporaryBlobs = [];
  try {
    validateRequest();
    // 本地模式要求进程在跑；远程模式没有本地进程，就绪与否只看健康检查。
    if (!state.connected) {
      throw new Error(
        state.runtime?.mode === "remote"
          ? t("error.remoteNotReady", "远程服务未连接，请在配置页检查地址与令牌。")
          : t("error.runtimeNotReady", "请先启动托管运行时。"),
      );
    }
    elements.generate.disabled = true;
    elements.generate.textContent = t("action.generating", "生成中…");
    setStatus(t("action.generating", "生成中…"));
    const startedAt = performance.now();
    const speakerBlob = state.selectedSpeaker
      ? { blob_id: state.selectedSpeaker.blob_id }
      : await uploadFile(elements.speakerAudio.files[0]);
    if (!state.selectedSpeaker) temporaryBlobs.push(speakerBlob.blob_id);
    const emotionBlob =
      selectedEmotionMode() === "audio"
        ? state.selectedEmotion
          ? { blob_id: state.selectedEmotion.blob_id }
          : await uploadFile(elements.emotionAudio.files[0])
        : null;
    if (emotionBlob && !state.selectedEmotion) temporaryBlobs.push(emotionBlob.blob_id);
    const result = await runtimeInvoke(
      "runtime.request",
      synthesisInput(speakerBlob, emotionBlob),
      900_000,
    );
    showAudioResult(result, draft());
    state.version += 1;
    setConnected(true, state.service);
    setStatus(
      `${t("result.ready", "生成完成")} · ${((performance.now() - startedAt) / 1000).toFixed(1)} s`,
      "success",
    );
    await persist();
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    await Promise.all(
      temporaryBlobs.map((blobId) =>
        window.stabledgePlugin.storage.blob.delete(blobId).catch(() => {}),
      ),
    );
    elements.generate.disabled = !state.connected;
    elements.generate.textContent = t("action.generate", "生成语音");
  }
}

function draft() {
  return {
    text: elements.text.value,
    emotion_mode: selectedEmotionMode(),
    emotion_text: elements.emotionText.value,
    emotion_alpha: Number(elements.emotionWeight.value),
    target_duration_seconds: Number(elements.targetDuration.value) || null,
  };
}

function snapshot() {
  return {
    version: state.version,
    service: {
      connected: state.connected,
      mode: state.runtime?.mode ?? "local",
      device: state.runtime?.device ?? null,
      managed: state.runtime?.mode !== "remote",
      runtime_state: state.runtime?.state ?? "unknown",
      model: state.service?.model ?? null,
      upstream_revision: state.service?.upstream_revision ?? null,
    },
    draft: {
      ...draft(),
      speaker_reference:
        state.selectedSpeaker?.name ?? elements.speakerAudio.files?.[0]?.name ?? null,
      emotion_reference:
        state.selectedEmotion?.name ?? elements.emotionAudio.files?.[0]?.name ?? null,
    },
    result: state.result,
    actions: {
      tts_prepare: {
        payload: {
          text: "string",
          emotion_mode: "speaker|audio|text",
          emotion_text: "string?",
          emotion_alpha: "0..1?",
          target_duration_seconds: "number?",
        },
      },
      tts_generate: {
        payload: "same as tts_prepare",
        requires_selected_speaker_reference: true,
        requires_user_confirmation: true,
      },
    },
    constraints: {
      service_is_host_managed: state.runtime?.mode !== "remote",
      runtime_token_is_never_exposed_to_plugin: true,
      target_duration_is_ffmpeg_postprocessing: true,
    },
  };
}

// 宿主对 context.publish 限流（60s 窗口 30 次）。除内容去重外再加令牌桶：
// 短突发（用户连续操作、Agent 动作）最多 4 次立即发布，持续速率压到
// 1 次/2.5s（24/min + 突发 < 30），超出的变更合并到一次尾随发布，最终状态不丢。
const PUBLISH_MIN_INTERVAL_MS = 2500;
const PUBLISH_BURST = 4;

function takePublishToken() {
  const now = Date.now();
  const gained = Math.floor((now - state.publishRefillAt) / PUBLISH_MIN_INTERVAL_MS);
  if (gained > 0) {
    state.publishTokens = Math.min(PUBLISH_BURST, state.publishTokens + gained);
    state.publishRefillAt += gained * PUBLISH_MIN_INTERVAL_MS;
    if (state.publishTokens === PUBLISH_BURST) state.publishRefillAt = now;
  }
  if (state.publishTokens > 0) {
    state.publishTokens -= 1;
    return 0;
  }
  return state.publishRefillAt + PUBLISH_MIN_INTERVAL_MS - now;
}

async function publish({ force = false } = {}) {
  const nextSnapshot = snapshot();
  const serialized = JSON.stringify(nextSnapshot);
  if (!force && serialized === state.lastPublishedSnapshot) return false;
  const wait = takePublishToken();
  if (wait > 0) {
    clearTimeout(state.publishTimer);
    state.publishTimer = setTimeout(() => void publish().catch(() => {}), wait);
    return false;
  }
  state.lastPublishedSnapshot = serialized;
  try {
    await window.stabledgePlugin.context.publish(nextSnapshot);
  } catch (error) {
    // 发布失败（含限流）时清掉去重缓存，让下一次调用能重试。
    state.lastPublishedSnapshot = null;
    throw error;
  }
  return true;
}

async function persist() {
  await window.stabledgePlugin.storage.set("draft", draft());
  await publish();
  await window.stabledgePlugin.ui.setDirty(false);
}

function schedulePersist() {
  clearTimeout(state.persistTimer);
  state.persistTimer = setTimeout(() => void persist().catch(() => {}), 350);
}

function applyDraft(value = {}) {
  if (typeof value.text === "string") elements.text.value = value.text.slice(0, 5000);
  if (["speaker", "audio", "text"].includes(value.emotion_mode)) {
    selectEmotionMode(value.emotion_mode);
  }
  if (typeof value.emotion_text === "string") {
    elements.emotionText.value = value.emotion_text.slice(0, 500);
  }
  if (Number.isFinite(Number(value.emotion_alpha))) {
    elements.emotionWeight.value = String(Math.max(0, Math.min(1, Number(value.emotion_alpha))));
  }
  const duration = Number(value.target_duration_seconds);
  elements.targetDuration.value = Number.isFinite(duration) && duration > 0 ? String(duration) : "";
  renderInputs();
}

function renderInputs() {
  elements.textCount.textContent = `${elements.text.value.length} / 5000`;
  elements.emotionWeightValue.textContent = Number(elements.emotionWeight.value).toFixed(2);
  renderEmotionMode();
}

function applyTranslations() {
  document.documentElement.lang = state.locale;
  for (const element of document.querySelectorAll("[data-i18n]")) {
    element.textContent = t(element.dataset.i18n, element.textContent);
  }
  for (const element of document.querySelectorAll("[data-i18n-placeholder]")) {
    element.placeholder = t(element.dataset.i18nPlaceholder, element.placeholder);
  }
  // 齿轮按钮里是 SVG，不能走 textContent 那条路，只翻译它的 title/aria-label。
  for (const element of document.querySelectorAll("[data-i18n-title]")) {
    const label = t(element.dataset.i18nTitle, element.title);
    element.title = label;
    element.setAttribute("aria-label", label);
  }
  setConnected(state.connected, state.service);
  renderHardware(state.hardware);
  if (state.runtime) renderSetup(state.runtime);
  if (state.view === "loading") {
    renderLoading(
      elements.loadingError.classList.contains("hidden") ? "" : elements.loadingError.textContent,
    );
  }
  // 授权声明强制确认：翻译刷新后仍保持勾选且不可取消。
  elements.rightsConfirmed.checked = true;
  elements.rightsConfirmed.disabled = true;
}

async function handleAgentAction(event) {
  const action = event?.event;
  const payload = event?.payload ?? {};
  if (!["tts_prepare", "tts_generate"].includes(action)) return;
  applyDraft(payload);
  state.version += 1;
  await persist();
  if (action === "tts_prepare") {
    setStatus(t("status.agentPrepared", "Agent 已填入合成参数，请检查参考音频后生成。"));
    return;
  }
  if (!elements.speakerAudio.files?.[0]) {
    setStatus(
      t("status.agentGenerateBlocked", "Agent 请求生成，但尚未选择音色参考音频。"),
      "error",
    );
    return;
  }
  await generate();
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  state.locale = window.stabledgePlugin.i18n.locale || host.locale || "zh-CN";
  applyDraft((await window.stabledgePlugin.storage.get("draft")) ?? {});
  await loadLibrary();
  applyTranslations();
  window.stabledgePlugin.i18n.onChange(({ locale }) => {
    state.locale = locale;
    applyTranslations();
  });
  window.stabledgePlugin.events.on("agent.custom", (event) => {
    void handleAgentAction(event).catch((error) => setStatus(error.message, "error"));
  });
  window.stabledgePlugin.events.on("host.files_dropped", (payload) => {
    void handleDroppedFiles(payload?.files).catch((error) => setStatus(error.message, "error"));
  });
  await refreshRuntime().catch(showRuntimeError);
  // 配置齐备时打开插件即自动启动；未配置则停在配置页。
  if (isConfigured(state.runtime)) {
    await beginBoot();
  } else if (state.view === "setup" && selectedMode() === "local") {
    // 硬件探测要 spawn nvidia-smi，只在真的会看到它的时候做。
    await refreshHardware();
  }
}

elements.saveSpeaker.addEventListener("click", () => {
  void saveCurrentReference("voice").catch((error) => setStatus(error.message, "error"));
});
elements.saveEmotion.addEventListener("click", () => {
  void saveCurrentReference("emotion").catch((error) => setStatus(error.message, "error"));
});
elements.speakerAudio.addEventListener("change", () => {
  state.selectedSpeaker = null;
  renderLibrary();
  schedulePersist();
  void publish();
});
elements.emotionAudio.addEventListener("change", () => {
  state.selectedEmotion = null;
  renderLibrary();
  schedulePersist();
  void publish();
});

elements.openSetup.addEventListener("click", () => {
  // 手动进配置页要"钉住"：否则下一次轮询发现配置齐备就把用户弹回工作台。
  state.viewPinned = true;
  setView("setup");
  if (!state.hardware) void refreshHardware();
});
elements.loadingOpenSetup.addEventListener("click", () => {
  state.viewPinned = true;
  setView("setup");
  if (!state.hardware) void refreshHardware();
});
elements.loadingRetry.addEventListener("click", () => {
  void beginBoot({ force: true });
});
elements.backToMain.addEventListener("click", () => {
  state.viewPinned = false;
  if (state.connected) {
    state.boot = "ready";
    setView("main");
    return;
  }
  void beginBoot({ force: true });
});
for (const input of document.querySelectorAll('input[name="runtime-mode"]')) {
  input.addEventListener("change", () => {
    renderMode();
    if (selectedMode() === "local" && !state.hardware) void refreshHardware();
  });
}
for (const input of document.querySelectorAll('input[name="runtime-device"]')) {
  input.addEventListener("change", () => {
    state.deviceTouched = true;
    renderDeviceNote();
  });
}
elements.hardwareRefresh.addEventListener("click", () => void refreshHardware());

elements.runtimeInstall.addEventListener("click", () => {
  const gpu = selectedDevice() === "gpu";
  const message = t(
    gpu ? "runtime.installConfirmGpu" : "runtime.installConfirmCpu",
    gpu
      ? "将安装独立 Python 环境与 IndexTTS2 源码，含 CUDA 版 torch（约 8 GB），不含模型。模型需之后自行放入模型文件夹。继续？"
      : "将安装独立 Python 环境与 IndexTTS2 源码，使用纯 CPU 版 torch（约 2 GB），不含模型。模型需之后自行放入模型文件夹。继续？",
  );
  if (!confirm(message)) return;
  void (async () => {
    try {
      setSetupMessage("");
      // 设备偏好必须先落盘：安装过程据此决定装哪个 torch 构建。
      await runtimeInvoke("runtime.save_config", { mode: "local", device: selectedDevice() });
      await runtimeAction("runtime.install");
    } catch (error) {
      showRuntimeError(error);
    }
  })();
});

elements.remoteSave.addEventListener("click", () => {
  void (async () => {
    try {
      setSetupMessage(t("remote.saving", "正在保存并测试连接…"));
      const token = elements.remoteToken.value.trim();
      await runtimeInvoke("runtime.save_config", {
        mode: "remote",
        device: selectedDevice(),
        base_url: elements.remoteUrl.value.trim(),
        // 留空表示保留已存的令牌，省去用户每次改地址都重新粘一遍。
        ...(token ? { token } : {}),
      });
      elements.remoteToken.value = "";
      const health = await runtimeInvoke("runtime.health", {}, 30_000);
      state.service = health;
      setConnected(health.status === "ready", health);
      setSetupMessage(t("remote.connected", "连接成功，已可开始合成。"), "success");
      await refreshRuntime();
    } catch (error) {
      setConnected(false);
      showRuntimeError(error);
      await refreshRuntime().catch(() => {});
    }
  })();
});

elements.remoteClear.addEventListener("click", () => {
  const message = t(
    "remote.clearConfirm",
    "将删除已保存的服务地址与访问令牌，并切回本机部署方式。是否继续？",
  );
  if (confirm(message)) {
    setConnected(false);
    void runtimeAction("runtime.clear_remote");
  }
});
elements.modelOpen.addEventListener("click", () => {
  void (async () => {
    try {
      await runtimeInvoke("runtime.open_model_dir", {}, 30_000);
    } catch (error) {
      showRuntimeError(error);
    }
  })();
});
// 来源页由宿主打开：iframe 是 sandbox="allow-scripts"，这里开不了外链。传的是
// 来源枚举名而非 URL，具体地址由宿主拼。
function openModelSource(source) {
  void (async () => {
    try {
      await runtimeInvoke("runtime.open_model_source", { source }, 30_000);
    } catch (error) {
      showRuntimeError(error);
    }
  })();
}

elements.modelSourceMirror.addEventListener("click", () => openModelSource("mirror"));
elements.modelSourceHf.addEventListener("click", () => openModelSource("huggingface"));
elements.modelSourceModelScope.addEventListener("click", () => openModelSource("modelscope"));
elements.modelCopyCommand.addEventListener("click", () => {
  const status = state.runtime;
  if (!status?.model_repo) return;
  // 仓库、revision、目标目录全部取自宿主状态，避免 UI 里再写一份 sha。
  const command = [
    `$env:HF_ENDPOINT="https://hf-mirror.com"`,
    `hf download ${status.model_repo} --revision ${status.model_revision} --local-dir "${status.model_dir}"`,
  ].join("\n");
  void navigator.clipboard
    ?.writeText(command)
    .then(() =>
      setStatus(t("model.commandCopied", "下载命令已复制，粘贴到终端执行即可。"), "success"),
    )
    .catch(() => setStatus(t("runtime.logCopyFailed", "复制失败，请手动选择文本。"), "error"));
});
elements.modelRecheck.addEventListener(
  "click",
  () => void refreshRuntime().catch(showRuntimeError),
);
elements.modelDownload.addEventListener("click", () => {
  const message = t(
    "model.downloadConfirm",
    "将通过镜像自动下载模型（约 5.9 GB）。若长时间无进展，可取消后改为自行下载并放入模型文件夹。继续？",
  );
  if (confirm(message)) {
    void runtimeAction("runtime.download_model", { source: "mirror" });
  }
});
elements.runtimeStart.addEventListener("click", () => void runtimeAction("runtime.start"));
elements.runtimeStop.addEventListener("click", () => void runtimeAction("runtime.stop"));
elements.runtimeCancel.addEventListener("click", () => void runtimeAction("runtime.cancel"));
elements.runtimeUninstall.addEventListener("click", () => {
  const message = t(
    "runtime.uninstallConfirm",
    "将删除运行时、Python 环境，以及模型文件夹里的模型（约 5.9 GB，需重新下载）。是否继续？",
  );
  if (confirm(message)) {
    void runtimeAction("runtime.uninstall");
  }
});
elements.runtimeLog.addEventListener("toggle", () => {
  if (elements.runtimeLog.open) void refreshLog().catch(() => {});
});
elements.runtimeLogCopy.addEventListener("click", (event) => {
  // 按钮在 <summary> 里，不拦住事件会顺带把面板折叠掉。
  event.preventDefault();
  event.stopPropagation();
  const text = elements.runtimeLogBody.textContent ?? "";
  void navigator.clipboard
    ?.writeText(text)
    .then(() => setStatus(t("runtime.logCopied", "日志已复制到剪贴板。"), "success"))
    .catch(() => setStatus(t("runtime.logCopyFailed", "复制失败，请手动选择文本。"), "error"));
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    clearTimeout(state.runtimePoll);
    return;
  }
  if (["installing", "cancelling", "starting"].includes(state.runtime?.state)) {
    void refreshRuntime().catch(showRuntimeError);
  }
});

elements.generate.addEventListener("click", () => void generate());
elements.cancel.addEventListener("click", () => {});
elements.clearResult.addEventListener("click", () => {
  clearAudioResult();
  state.version += 1;
  void publish();
});
// 只给工作台的表单挂草稿持久化：配置页的地址/令牌/模式选择不属于草稿，
// 挂上去只会让每次输入都白跑一次 persist 与 publish。
for (const input of document.querySelectorAll("#main-view input, #main-view textarea")) {
  input.addEventListener("input", () => {
    renderInputs();
    void window.stabledgePlugin?.ui.setDirty(true);
    if (!["file", "password"].includes(input.type)) schedulePersist();
  });
  input.addEventListener("change", () => {
    renderInputs();
    void publish();
  });
}

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
