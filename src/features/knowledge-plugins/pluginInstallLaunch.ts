/**
 * 两个安装入口（能力页插件区 `PluginManagerSection`、双击 `.seplugin` 的
 * `PluginFileInstallHost`）共用的审阅默认值与安装之后的动作，两处不各写一遍。
 *
 * 用户 11-14：外置窗口插件「居然需要三步才能打开」——装完、启用成功后直接把主窗口打开，
 * 启动方式（常驻 / 手动）在安装对话框里一次选好。启动方式在安装成功后就保存，只点「安装」
 * 也不丢；开主窗口仍只在「安装并启用」且启用成功之后。
 *
 * 对话框里选什么就写什么，选手动也写：卸载不清宿主的常驻名单，重装时本机没有安装记录、按首次
 * 安装预选手动，若跳过不写，名单里残留的旧 id 会让宿主照常驻开窗，压过用户刚选的手动。
 */
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginManifest } from "../../generated/commands";
import type { PluginInstallGrantSelection } from "../../platform/commands";
import { logger } from "../../platform/log";
import { openPluginWindow } from "../../platform/pluginWindows";
import { markAbilityInstalled } from "../../stores/abilityHighlightStore";
import {
  activationMode,
  usePluginActivationStore,
} from "../plugin-workspace/pluginActivationStore";
import { installPlugin } from "./api";
import { manifestMainWindows, type PluginInstallLaunchMode } from "./pluginInstallLaunchModel";

const LOG_TAG = "[knowledge-plugins]";
const HOST_WORKER = "host";

export interface PluginInstallReviewDefaults {
  /** 已授予的可选权限；外观五项的默认勾选由审阅框自己并入。 */
  initialSelectedOptionalPermissions: PluginInstallGrantSelection[];
  /** 重装时的当前启动方式；首次安装为 `null`（审阅框按清单推默认值）。 */
  currentLaunchMode: PluginInstallLaunchMode | null;
  /**
   * 重装时用户明确拒绝过的 workspace 权限名（见 `KnowledgePlugin.declinedWorkspacePermissions`）：
   * 审阅框不再替用户预勾其中的外观项。首次安装没有，外观五项照旧全部预勾。
   */
  declinedOptionalPermissions?: string[];
}

/** 审阅框的初始值：重装沿用已授予的可选权限、当前启动方式与用户拒绝过的权限。 */
export function installReviewDefaults(
  installed: KnowledgePlugin | undefined,
): PluginInstallReviewDefaults {
  if (!installed) return { initialSelectedOptionalPermissions: [], currentLaunchMode: null };
  return {
    initialSelectedOptionalPermissions: [
      ...installed.grantedPermissions.map((permission) => ({ permission })),
      ...installed.hostPermissions
        .filter((permission) => permission.granted)
        .map((permission) => ({ permission: permission.permission, worker: HOST_WORKER })),
    ],
    currentLaunchMode: activationMode(usePluginActivationStore.getState(), installed.pluginId),
    declinedOptionalPermissions: installed.declinedWorkspacePermissions,
  };
}

export interface InstallLaunchRequest {
  pluginId: string;
  manifest: PluginManifest;
  /** 审阅框里选的启动方式；插件没有主窗口时为 `null`。 */
  launchMode: PluginInstallLaunchMode | null | undefined;
}

/** 启用成功后要打开主窗口的插件。 */
export type InstallMainWindowsRequest = Pick<InstallLaunchRequest, "pluginId" | "manifest">;

/** 审阅框里确认要装的包与授权选择，原样交给 `plugin_install`。 */
export interface InstallPackageRequest {
  path: string;
  selection: PluginInstallGrantSelection[];
  approveTrustedWorkers: boolean;
}

/**
 * 安装成功后立即调用，与是否启用、启用是否成功无关。没有主窗口的插件（`launchMode` 为空）
 * 什么都不做。
 *
 * 有主窗口时总是把对话框里选的启动方式写一次，首次安装选手动也写：卸载不清常驻名单，重装时
 * 要以对话框为准。宿主改回手动不做准入检查，名单里本来没有就是空操作。
 *
 * 失败只记日志：旧宿主不接受未启用（或任何）窗口插件设常驻时返回 `PLUGIN_NOT_ACTIVATABLE`。
 * 新宿主接受「已安装未启用」的窗口插件设常驻，此时不开窗；之后启用时由宿主自己打开主窗口。
 */
export async function saveInstallLaunchMode({
  pluginId,
  manifest,
  launchMode: mode,
}: InstallLaunchRequest): Promise<void> {
  if (!mode || manifestMainWindows(manifest).length === 0) return;
  try {
    await usePluginActivationStore.getState().setMode(pluginId, mode);
  } catch (error: unknown) {
    logger.warn(`${LOG_TAG} install launch mode save failed`, {
      pluginId,
      mode,
      error: String(error),
    });
  }
}

/**
 * 两个入口共用的安装一步：装包、标记「刚装上」的高亮，再保存启动方式。装包失败时直接抛出，
 * 不保存；保存失败不抛（见 `saveInstallLaunchMode`），调用方照常走启用。
 */
export async function installAndSaveLaunchMode(
  pkg: InstallPackageRequest,
  launch: InstallLaunchRequest,
): Promise<void> {
  await installPlugin(pkg.path, false, pkg.selection, pkg.approveTrustedWorkers);
  markAbilityInstalled("plugin", launch.pluginId);
  await saveInstallLaunchMode(launch);
}

/**
 * 「安装并启用」且启用成功后调用；只点「安装」、启用失败或被取消时不调用。没有主窗口的插件
 * 什么都不做。
 *
 * 把全部主窗口各开一次（与用户点入口同一个宿主调用）。主窗口是单实例：启动方式已在安装后
 * 保存，常驻插件启用时宿主可能已经自己打开了它，这里再开只会聚焦，不会多开。开窗失败只记
 * 日志，也不回退到面板——有主窗口的 workspace 没有面板。
 */
export async function openInstallMainWindows({
  pluginId,
  manifest,
}: InstallMainWindowsRequest): Promise<void> {
  for (const { windowId } of manifestMainWindows(manifest)) {
    try {
      // 用户刚点了「安装并启用」，属于用户手势。
      await openPluginWindow({ plugin_id: pluginId, window_id: windowId, user_activated: true });
    } catch (error: unknown) {
      logger.warn(`${LOG_TAG} install main window open failed`, {
        pluginId,
        windowId,
        error: String(error),
      });
    }
  }
}
