/**
 * 更新安装包的后台下载与安装（宿主 `commands::update_staging`）。
 *
 * 安装包由宿主下载、验签并存到本机缓存目录，界面只拿到版本号和大小。
 * 更新窗口里的「下载并安装」不走这里，仍用 `./updater` 的句柄边下边显示进度。
 *
 * 三条命令只许主窗口调用，别的窗口调用会以 `PLUGIN_WINDOW_COMMAND_DENIED` 失败。
 */
import type { StagedUpdate } from "../generated/commands";
import { CMD } from "./commands";
import { CommandError, invokeCommand } from "./invoke";
import { UPDATE_STAGING_ERROR } from "./updateStagingErrorCodes";

export type { StagedUpdate };

/**
 * 让宿主后台下载 `expectedVersion` 的安装包；返回时安装包已就绪。
 * 调用会持续到下载结束（宿主侧有整体时限）。这个版本已经下好时立即返回；
 * 已有一次下载在进行时以 `UPDATE_STAGING_IN_PROGRESS` 失败。
 * `target` 是更新通道（替换清单地址里的 `{{target}}`），必须和界面检查更新时用的是同一个。
 */
export function downloadUpdateInBackground(
  expectedVersion: string,
  target: string,
): Promise<StagedUpdate> {
  return invokeCommand<StagedUpdate>(CMD.UPDATES_BACKGROUND_DOWNLOAD, { expectedVersion, target });
}

/**
 * 后台下载失败的原因是不是「这条路走不通」：当前平台不支持，或更新包不是单个可执行安装包。
 * 这种失败重试没有用，界面应当回到手动的「下载并安装」。
 */
export function isBackgroundDownloadUnsupported(error: unknown): boolean {
  return (
    CommandError.is(error) && error.code === UPDATE_STAGING_ERROR.UPDATE_STAGING_PACKAGE_UNSUPPORTED
  );
}

/** 宿主当前已就绪的安装包；没有时为 `null`。 */
export function getStagedUpdate(): Promise<StagedUpdate | null> {
  return invokeCommand<StagedUpdate | null>(CMD.UPDATES_STAGED_GET);
}

/** 启动已就绪的 `version` 安装包；成功后宿主自己退出应用，由安装包把新版本重新打开。 */
export function installStagedUpdate(version: string): Promise<void> {
  return invokeCommand<void>(CMD.UPDATES_STAGED_INSTALL, { version });
}
