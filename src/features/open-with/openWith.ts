/**
 * 受控入口的统一执行器：解析（`resolveOpenAction`）→ 执行 → 失败兜底与提示。
 *
 * - 可执行文件被宿主拦截（`FS_OPEN_EXECUTABLE_BLOCKED`）：提示，点提示在文件夹中显示。
 * - 远程路径的系统类动作（`SSH_LOCAL_ONLY_OPERATION`）：回退应用内；应用内也打不开就提示下载。
 * - 外部程序 / 选定程序启动失败（含 `FS_OPEN_HANDLER_UNAVAILABLE`）：回退系统默认并提示一次。
 * - `chooser` / `lightbox` 交回调用方处理（它们是界面行为，执行器不持有界面）。
 * - `mediaViewer` 走查看器登记的入口，未登记时交系统。
 */
import { i18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError, invokeCmd } from "../../platform/invoke";
import { hostTextKey } from "../../platform/linuxTextKeys";
import { logger } from "../../platform/log";
import { useSystemReminderStore } from "../system-reminders";
import { readChatPaneVisibility } from "../chat-workspace/chatPaneVisibility";
import { openChatFile } from "../chat-peek/openFromChat";
import type { ChatPeekRange } from "../chat-peek/chatPeekStore";
import { candidatesForExt } from "../plugin-editors/pluginEditorCatalog";
import { openPluginEditor } from "../plugin-editors/openPluginEditor";
import { rememberedForExt } from "../plugin-editors/pluginEditorPrefs";
import { openPluginEditorPrompt } from "../plugin-editors/pluginEditorPromptStore";
import { readPluginEditorCandidates } from "../plugin-editors/pluginEditorStore";
import { openPluginPackageForInstall } from "../plugin-file-open/openPluginPackage";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";
import { openThemePackageForImport } from "../theme/import/openThemePackage";
import { isThemePackagePath } from "../../platform/themePackageDrop";
import { canOpenInApp, extOfPath } from "./openChoices";
import { forgetOpenHandlers, invokeOpenWithHandler } from "./openHandlers";
import { OPEN_WITH_TOAST_ID_PREFIX, OPEN_WITH_TOAST_MS } from "./openWithConstants";
import { readOpenWithPrefs } from "./openWithPrefs";
import type { OpenAction, OpenRequest } from "./openWithTypes";
import { resolveOpenAction, type OpenContext } from "./resolveOpenAction";

export interface OpenWithOptions {
  /** 应用内打开时定位的行范围。 */
  range?: ChatPeekRange;
  /** 外部代码编辑器跳到的行（1-based）。 */
  line?: number | null;
  /** 应用内打开时亮起编辑器栏（从弹窗里打开，弹窗关闭后不该再叠预览窗）。 */
  showEditor?: boolean;
  /** 文件树：编辑器栏隐藏时弹选择框。 */
  onChooser?: () => void;
  /** 图片入口：保持灯箱。 */
  onLightbox?: () => void;
  /** 可播视频进媒体查看器；省略时用已登记的查看器入口。 */
  onMediaViewer?: () => void;
}

type MediaViewerOpener = (path: string) => void;
let mediaViewerOpener: MediaViewerOpener | null = null;

/**
 * 媒体查看器挂载时登记入口（不反向 import 查看器，避免循环依赖）。
 * 返回注销函数。
 */
export function registerMediaViewerOpener(opener: MediaViewerOpener): () => void {
  mediaViewerOpener = opener;
  return () => {
    if (mediaViewerOpener === opener) mediaViewerOpener = null;
  };
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function toast(kind: string, path: string, title: string, message: string, action?: () => void) {
  useSystemReminderStore.getState().upsert({
    id: `${OPEN_WITH_TOAST_ID_PREFIX}${kind}:${path}`,
    tone: "warning",
    title,
    message,
    action,
    autoDismissMs: OPEN_WITH_TOAST_MS,
  });
}

const t = (key: string, options?: Record<string, unknown>) =>
  i18n.t(key, { ns: "common", ...options });

export function revealPath(path: string): Promise<void> {
  return invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, { path });
}

function notifyBlocked(path: string): void {
  const blocked = t(hostTextKey(`openWith.error.${ERROR_CODE.FS_OPEN_EXECUTABLE_BLOCKED}`));
  toast(
    "blocked",
    path,
    t("openWith.toast.blockedTitle", { name: baseName(path) }),
    `${blocked} ${t("openWith.toast.clickToReveal")}`,
    () => void revealPath(path).catch((e: unknown) => logger.warn("[open-with] reveal", e)),
  );
}

function notifyRemoteUnsupported(path: string): void {
  toast(
    "remote",
    path,
    t("openWith.toast.remoteUnsupportedTitle", { name: baseName(path) }),
    t("openWith.toast.remoteUnsupportedMessage"),
  );
}

function errorCode(error: unknown): string | null {
  return CommandError.is(error) ? error.code : null;
}

/** 系统默认程序打开；被拦截时提示，远程时回退应用内。 */
export async function openWithSystem(path: string, options: OpenWithOptions = {}): Promise<void> {
  try {
    await invokeCmd(CMD.FS_OPEN_PATH, { path });
  } catch (error) {
    await handleSystemError(path, error, options);
  }
}

async function handleSystemError(path: string, error: unknown, options: OpenWithOptions) {
  const code = errorCode(error);
  if (code === ERROR_CODE.FS_OPEN_EXECUTABLE_BLOCKED) {
    notifyBlocked(path);
    return;
  }
  if (code === ERROR_CODE.SSH_LOCAL_ONLY_OPERATION) {
    if (canOpenInApp(path)) await openChatFile(path, { range: options.range });
    else notifyRemoteUnsupported(path);
    return;
  }
  throw error;
}

async function openWithExternal(path: string, editorId: string, options: OpenWithOptions) {
  try {
    await invokeCmd(CMD.FS_OPEN_IN_EXTERNAL_EDITOR, { editorId, path, line: options.line ?? null });
  } catch (error) {
    if (errorCode(error) === ERROR_CODE.SSH_LOCAL_ONLY_OPERATION) {
      await handleSystemError(path, error, options);
      return;
    }
    logger.warn("[open-with] 外部程序打开失败，改用系统默认", editorId, error);
    toast(
      "fallback",
      path,
      t("openWith.toast.externalFailedTitle", { name: baseName(path) }),
      t("openWith.toast.externalFailedMessage"),
    );
    await openWithSystem(path, options);
  }
}

/** 用「选择其他应用…」选定的程序打开；程序不可用或启动失败时回退系统默认。 */
export async function openWithHandlerToken(
  path: string,
  token: string,
  options: OpenWithOptions = {},
): Promise<void> {
  try {
    await invokeOpenWithHandler(path, token);
  } catch (error) {
    const code = errorCode(error);
    if (
      code === ERROR_CODE.FS_OPEN_EXECUTABLE_BLOCKED ||
      code === ERROR_CODE.SSH_LOCAL_ONLY_OPERATION
    ) {
      await handleSystemError(path, error, options);
      return;
    }
    forgetOpenHandlers(path);
    logger.warn("[open-with] 选定程序打开失败，改用系统默认", code, error);
    const unavailable = code === ERROR_CODE.FS_OPEN_HANDLER_UNAVAILABLE;
    toast(
      "fallback",
      path,
      t(
        unavailable
          ? "openWith.toast.handlerUnavailableTitle"
          : "openWith.toast.externalFailedTitle",
        {
          name: baseName(path),
        },
      ),
      t("openWith.toast.externalFailedMessage"),
    );
    await openWithSystem(path, options);
  }
}

/** 按已解析的动作执行；返回实际执行的动作，便于测试与调用方收尾。 */
export async function runOpenAction(
  path: string,
  action: OpenAction,
  options: OpenWithOptions = {},
): Promise<OpenAction> {
  switch (action.kind) {
    case "app":
      await openChatFile(path, { range: options.range, direct: options.showEditor ?? false });
      break;
    case "system":
      await openWithSystem(path, options);
      break;
    case "browser":
      await invokeCmd(CMD.FS_OPEN_IN_BROWSER, { path });
      break;
    case "reveal":
      await revealPath(path);
      break;
    case "external":
      await openWithExternal(path, action.editorId, options);
      break;
    case "handler":
      await openWithHandlerToken(path, action.token, options);
      break;
    case "chooser":
      options.onChooser?.();
      break;
    case "lightbox":
      options.onLightbox?.();
      break;
    case "mediaViewer":
      if (options.onMediaViewer) options.onMediaViewer();
      else if (mediaViewerOpener) mediaViewerOpener(path);
      // 查看器未挂载（如独立窗口）时交给系统播放器。
      else await openWithSystem(path, options);
      break;
    case "remoteUnsupported":
      notifyRemoteUnsupported(path);
      break;
    case "pluginInstall":
      openPluginPackageForInstall(path);
      break;
    case "themeImport":
      openThemePackageForImport(path);
      break;
    case "pluginEditor":
      openPluginEditor(path, action.pluginId, action.editorId);
      break;
    case "pluginPrompt":
      // 提示框由 OpenWithHost 渲染；「用默认方式打开」走不含插件分支的原解析。
      break;
  }
  return action;
}

function openContext(path: string, withPlugins: boolean): OpenContext {
  const ext = extOfPath(path);
  return {
    prefs: readOpenWithPrefs(),
    editorVisible: readChatPaneVisibility().editor,
    pluginEditor: withPlugins
      ? {
          candidates: candidatesForExt(readPluginEditorCandidates(), ext),
          remembered: rememberedForExt(ext),
        }
      : undefined,
  };
}

/** 不经插件分支的「默认方式」打开（插件提示框的「用默认方式打开」）。 */
export function openWithDefault(
  request: OpenRequest,
  options: OpenWithOptions = {},
): Promise<OpenAction> {
  const action = resolveOpenAction(request, openContext(request.path, false));
  return runOpenAction(request.path, action, options);
}

/** 受控入口的「打开」：按设置解析后执行。 */
export function openWith(request: OpenRequest, options: OpenWithOptions = {}): Promise<OpenAction> {
  if (request.isDirectory) {
    // 文件夹不进设置：交给系统文件管理器，远程由宿主拒绝（与改动前一致）。
    return invokeCmd(CMD.FS_OPEN_PATH, { path: request.path }).then(
      () => ({ kind: "system" }) as const,
    );
  }
  // Ctrl / ⌘ 点击插件包、主题包也不进编辑器：交给下面的解析（安装 / 导入审阅、远程提示）。
  const packagePath = isPluginPackagePath(request.path) || isThemePackagePath(request.path);
  if (request.direct && !packagePath) {
    return openChatFile(request.path, { range: options.range, direct: true }).then(
      () => ({ kind: "app" }) as const,
    );
  }
  const action = resolveOpenAction(request, openContext(request.path, true));
  if (action.kind === "pluginPrompt") {
    openPluginEditorPrompt({ request, openDefault: () => openWithDefault(request, options) });
  }
  return runOpenAction(request.path, action, options);
}
