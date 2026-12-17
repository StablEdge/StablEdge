/**
 * 云盘「下载到本机后打开」的流程状态（全局只挂一个 `CloudOpenDialog`）。
 *
 * 本地副本提示（可「不再提示」）→ 下载（进度、可取消）→ 宿主按动作打开 →
 * 需要时前端再交给外部编辑器 / 系统浏览器。选定程序已不可用时改用系统默认（缓存直接复用）。
 */
import { create } from "zustand";
import { i18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { EVENT } from "../../platform/events";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { hostTextKey } from "../../platform/linuxTextKeys";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { CLOUD_HOST_ACTION, type CloudDownloadPlan, type CloudOpenFile } from "./cloudOpen";
import { runOpenAction } from "./openWith";

/** UI 偏好：不再显示「这是一份本地副本」提示。 */
export const PREF_KEY_CLOUD_OPEN_SKIP_NOTICE = "files.cloudOpen.skipLocalCopyNotice";
const PREF_TRUE = "true";

export type CloudOpenPhase = "confirm" | "downloading" | "failed";

export interface CloudOpenJob {
  file: CloudOpenFile;
  plan: CloudDownloadPlan;
  phase: CloudOpenPhase;
  requestId: string;
  receivedBytes: number;
  totalBytes: number;
  error?: string;
}

interface CloudOpenState {
  job: CloudOpenJob | null;
  patch: (requestId: string, patch: Partial<CloudOpenJob>) => void;
  clear: (requestId?: string) => void;
}

export const useCloudOpenStore = create<CloudOpenState>((set) => ({
  job: null,
  patch: (requestId, patch) =>
    set((s) => (s.job?.requestId === requestId ? { job: { ...s.job, ...patch } } : s)),
  clear: (requestId) =>
    set((s) => (!requestId || s.job?.requestId === requestId ? { job: null } : s)),
}));

function skipNotice(): boolean {
  return useUiPreferences.getState().values[PREF_KEY_CLOUD_OPEN_SKIP_NOTICE] === PREF_TRUE;
}

/** 宿主具名码对应的文案；不是具名码或没有文案时为 `null`（调用方自己兜底）。 */
export function cloudOpenErrorText(error: unknown): string | null {
  if (!CommandError.is(error)) return null;
  const key = hostTextKey(`openWith.error.${error.code}`);
  if (i18n.exists(key, { ns: "common" })) return i18n.t(key, { ns: "common" });
  // 下载链路的具名码（重定向被拒等）与「下载 / 另存为」共用一套文案。
  const downloadKey = `cloud.download.error.${error.code}`;
  return i18n.exists(downloadKey, { ns: "kb" }) ? i18n.t(downloadKey, { ns: "kb" }) : null;
}

function failureText(error: unknown): string {
  const text = cloudOpenErrorText(error);
  if (text !== null) return text;
  return CommandError.is(error) ? error.message : String(error);
}

function cachedOpen(file: Pick<CloudOpenFile, "uuid">, requestId: string, action: string) {
  return invokeCmd(CMD.CLOUD_OPEN_CACHED, { objectUuid: file.uuid, requestId, action });
}

/**
 * `cloud_open_cached` 的返回值。`previewUrl` 对应宿主 `CloudOpenResult.preview_url`：
 * bindings 重新生成前先在这里按可选字段声明，生成后与生成类型自然合并。
 */
export type CloudOpenOutcome = Awaited<ReturnType<typeof cachedOpen>> & {
  previewUrl?: string | null;
};

/** 下载进度回调：已收到的字节与总字节。 */
export type CloudOpenProgressHandler = (receivedBytes: number, totalBytes: number) => void;

/** 只听自己这次请求的 `cloud_open_progress`。 */
function listenProgress(requestId: string, onProgress: CloudOpenProgressHandler) {
  return listenHostEvent(EVENT.HOST.CLOUD_OPEN_PROGRESS, (event) => {
    const { receivedBytes, totalBytes } = event.payload;
    if (event.payload.requestId === requestId) onProgress(receivedBytes, totalBytes);
  });
}

/**
 * 下载（或复用缓存）云盘对象并按 `action` 交给宿主；给了 `onProgress` 时回报这次请求的进度。
 * 应用内预览用 `CLOUD_HOST_ACTION.PREVIEW`，结果里的 `previewUrl` 直接交给 iframe / video / audio。
 */
export async function cloudOpenCached(
  file: Pick<CloudOpenFile, "uuid">,
  requestId: string,
  action: string,
  onProgress?: CloudOpenProgressHandler,
): Promise<CloudOpenOutcome> {
  const unlisten = onProgress ? listenProgress(requestId, onProgress) : null;
  try {
    const result: CloudOpenOutcome = await cachedOpen(file, requestId, action);
    return result;
  } finally {
    if (unlisten) void unlisten.then((stop) => stop());
  }
}

/** 通知宿主取消某次下载（宿主随后以 `CLOUD_OPEN_CANCELLED` 结束那次请求）。 */
export function cancelCloudOpenRequest(requestId: string): void {
  void invokeCmd(CMD.CLOUD_OPEN_CANCEL, { requestId }).catch((error: unknown) =>
    logger.warn("[cloud-open] 取消失败", error),
  );
}

async function download(job: CloudOpenJob): Promise<void> {
  const { file, plan, requestId } = job;
  const { patch, clear } = useCloudOpenStore.getState();
  patch(requestId, { phase: "downloading" });
  const unlisten = listenProgress(requestId, (receivedBytes, totalBytes) =>
    patch(requestId, { receivedBytes, totalBytes }),
  );
  try {
    const result = await cachedOpen(file, requestId, plan.hostAction);
    if (plan.after) await runOpenAction(result.path, plan.after);
    clear(requestId);
  } catch (error) {
    const code = CommandError.is(error) ? error.code : null;
    if (code === ERROR_CODE.CLOUD_OPEN_CANCELLED) {
      clear(requestId);
      return;
    }
    if (code === ERROR_CODE.FS_OPEN_HANDLER_UNAVAILABLE) {
      logger.warn("[cloud-open] 选定程序已不可用，改用系统默认", file.uuid);
      await retryWithSystem(job);
      return;
    }
    logger.warn("[cloud-open] 下载后打开失败", file.uuid, error);
    patch(requestId, { phase: "failed", error: failureText(error) });
  } finally {
    void unlisten.then((stop) => stop());
  }
}

async function retryWithSystem(job: CloudOpenJob): Promise<void> {
  const { patch, clear } = useCloudOpenStore.getState();
  try {
    await cachedOpen(job.file, job.requestId, CLOUD_HOST_ACTION.SYSTEM);
    clear(job.requestId);
  } catch (error) {
    patch(job.requestId, { phase: "failed", error: failureText(error) });
  }
}

/** 开始一次「下载到本机后打开」；已有进行中的任务时忽略。 */
export function startCloudOpen(file: CloudOpenFile, plan: CloudDownloadPlan): void {
  const current = useCloudOpenStore.getState().job;
  if (current?.phase === "downloading") return;
  const job: CloudOpenJob = {
    file,
    plan,
    phase: "confirm",
    requestId: crypto.randomUUID(),
    receivedBytes: 0,
    totalBytes: file.size_bytes,
  };
  useCloudOpenStore.setState({ job });
  if (skipNotice()) void download(job);
}

/** 本地副本提示里点「下载并打开」。 */
export function confirmCloudOpen(dontAskAgain: boolean): void {
  const job = useCloudOpenStore.getState().job;
  if (!job || job.phase !== "confirm") return;
  if (dontAskAgain) useUiPreferences.getState().set(PREF_KEY_CLOUD_OPEN_SKIP_NOTICE, PREF_TRUE);
  void download(job);
}

/** 取消：下载中通知宿主中止（宿主返回取消后关闭），其余阶段直接关闭。 */
export function cancelCloudOpen(): void {
  const job = useCloudOpenStore.getState().job;
  if (!job) return;
  if (job.phase !== "downloading") {
    useCloudOpenStore.getState().clear(job.requestId);
    return;
  }
  cancelCloudOpenRequest(job.requestId);
}
