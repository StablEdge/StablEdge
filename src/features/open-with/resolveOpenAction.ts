/**
 * 受控入口的「打开」解析（纯函数，方案 §3.3）。规则依次：
 *
 * 1. 文件夹：交给系统（文件管理器），不进设置；远程文件夹由宿主拒绝（与改动前一致）。
 *    插件包（`.seplugin`）：本机交给安装审阅（不看设置、不进编辑器），远程提示下载。
 *    主题包（`.sdt`）同理：本机交给主题导入审阅，远程提示下载。
 * 2. Ctrl / ⌘ 点击：强制应用内。
 * 3. 文件树在编辑器栏隐藏时：弹打开方式选择框（拍板 §5.6）。
 * 4. 图片入口：只有图片设成「系统默认」时才系统打开，否则保持灯箱。
 * 5. 远程路径：系统类动作回退应用内；应用内也打不开的提示下载。
 * 6. 插件编辑器（方案 §3.4，独立一段，先于细则）：只管内置打不开的本机文件。
 * 7. 本机网页可播的视频选了「应用内」：进媒体查看器。
 * 8. 其余：细则 → 大类 → 默认。
 */
import {
  canOpenInApp,
  effectiveChoiceForPath,
  extOfPath,
  isChoiceAllowedForExt,
  isInAppVideoExt,
} from "./openChoices";
import { isBuiltinSupportedExt, pluginRoutableExt } from "./builtinSupport";
import {
  EXTERNAL_CHOICE_PREFIX,
  HANDLER_CHOICE_PREFIX,
  OPEN_CHOICE,
  PLUGIN_CHOICE_REMEMBER_DEFAULT,
  isExternalChoice,
  isHandlerChoice,
  isPreferredPluginEditor,
  parsePluginChoice,
  type OpenAction,
  type OpenChoice,
  type OpenRequest,
  type OpenWithPrefs,
} from "./openWithTypes";
import { isPluginPackagePath } from "../plugin-file-open/pluginPackagePath";
import { isThemePackagePath } from "../../platform/themePackageDrop";

export interface OpenContext {
  prefs: OpenWithPrefs;
  /** 编辑器栏当前是否显示。 */
  editorVisible: boolean;
  /** 插件编辑器候选与记住的选择；省略时视为没有插件编辑器。 */
  pluginEditor?: PluginEditorOpenContext;
}

export interface PluginEditorOpenContext {
  /**
   * 能打开该文件扩展名的候选（已启用、已授权）。`priority` 是清单里的 `default` / `option`，
   * 缺省按 `default`。
   */
  candidates: ReadonlyArray<{ pluginId: string; editorId: string; priority?: string }>;
  /** 该扩展名记住的选择：`plugin:<id>/<editor>`、`default` 或没记住（null）。 */
  remembered: string | null;
}

/**
 * 插件编辑器分支：内置已支持的扩展名不接管（插件只进菜单候选，记住的选择也不生效）；
 * 没有扩展名或点开头的文件不进；远程文件宿主会拒绝；用户给该扩展名显式设过
 * 打开方式时尊重设置。记住的插件仍是候选就直接打开（不论 priority）；否则只有存在
 * `priority: "default"` 的候选时才弹「用插件打开？」，全是 `option` 时走原规则（插件只在
 * 「打开方式」菜单里）。返回 null 表示走原规则。
 */
export function pluginEditorAction(
  path: string,
  remote: boolean,
  context: OpenContext,
): OpenAction | null {
  const plugin = context.pluginEditor;
  if (!plugin || plugin.candidates.length === 0 || remote) return null;
  const ext = pluginRoutableExt(path);
  if (!ext || isBuiltinSupportedExt(ext)) return null;
  const explicit = context.prefs.exts[ext];
  if (explicit && explicit !== OPEN_CHOICE.INHERIT) return null;
  if (plugin.remembered === PLUGIN_CHOICE_REMEMBER_DEFAULT) return null;
  const remembered = plugin.remembered ? parsePluginChoice(plugin.remembered) : null;
  const live =
    remembered &&
    plugin.candidates.find(
      (item) => item.pluginId === remembered.pluginId && item.editorId === remembered.editorId,
    );
  // 记住的插件已停用 / 卸载：视为没记住，重新提示。
  if (live) return { kind: "pluginEditor", pluginId: live.pluginId, editorId: live.editorId };
  return plugin.candidates.some(isPreferredPluginEditor) ? { kind: "pluginPrompt" } : null;
}

export function actionForChoice(choice: OpenChoice): OpenAction {
  if (isExternalChoice(choice)) {
    return { kind: "external", editorId: choice.slice(EXTERNAL_CHOICE_PREFIX.length) };
  }
  if (isHandlerChoice(choice)) {
    return { kind: "handler", token: choice.slice(HANDLER_CHOICE_PREFIX.length) };
  }
  switch (choice) {
    case OPEN_CHOICE.SYSTEM:
      return { kind: "system" };
    case OPEN_CHOICE.BROWSER:
      return { kind: "browser" };
    case OPEN_CHOICE.REVEAL:
      return { kind: "reveal" };
    default:
      return { kind: "app" };
  }
}

/** 应用内打不开的类型（如 tif）：本机改交系统（危险类只显示位置），远程提示下载。 */
function appOrFallback(path: string, remote: boolean): OpenAction {
  if (canOpenInApp(path)) return { kind: "app" };
  if (remote) return { kind: "remoteUnsupported" };
  return isChoiceAllowedForExt(extOfPath(path), OPEN_CHOICE.SYSTEM)
    ? { kind: "system" }
    : { kind: "reveal" };
}

export function resolveOpenAction(request: OpenRequest, context: OpenContext): OpenAction {
  const { path, source, remote = false } = request;
  if (request.isDirectory) return { kind: "system" };
  if (isPluginPackagePath(path)) {
    return remote ? { kind: "remoteUnsupported" } : { kind: "pluginInstall" };
  }
  if (isThemePackagePath(path)) {
    return remote ? { kind: "remoteUnsupported" } : { kind: "themeImport" };
  }
  if (request.direct) return { kind: "app" };
  if (source === "fileTree" && !context.editorVisible) return { kind: "chooser" };

  const choice = effectiveChoiceForPath(path, context.prefs);
  if (source === "imageLightbox") {
    return choice === OPEN_CHOICE.SYSTEM && !remote ? { kind: "system" } : { kind: "lightbox" };
  }
  const plugin = pluginEditorAction(path, remote, context);
  if (plugin) return plugin;
  const action = actionForChoice(choice);
  if (action.kind === "app" && !remote && isInAppVideoExt(extOfPath(path))) {
    return { kind: "mediaViewer" };
  }
  if (action.kind === "app" || remote) return appOrFallback(path, remote);
  return action;
}
