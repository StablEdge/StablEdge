/**
 * 更新安装包的后台下载与安装（宿主 `commands::update_staging`）。
 *
 * 安装包由宿主下载、验签并存到本机缓存目录，界面只拿到版本号和大小。
 * 更新窗口里的「下载并安装」不走这里，仍用 `./updater` 的句柄边下边显示进度。
 *
 * 三条命令只许主窗口调用，别的窗口调用会以 `PLUGIN_WINDOW_COMMAND_DENIED` 失败。
 *
 * Linux 上「下载并安装」和强制更新也走这里（宿主下载，交给更新安装小程序安装），多出的修订号
 * 参数只在 Linux 上传；不传时宿主不核对修订号，参数表和改动前完全一样。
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
 * `expectedRevision`（Linux）是宿主检查更新时给的修订号，宿主据此核对是不是同一份包。
 */
export function downloadUpdateInBackground(
  expectedVersion: string,
  target: string,
  expectedRevision?: number,
): Promise<StagedUpdate> {
  const args =
    expectedRevision === undefined
      ? { expectedVersion, target }
      : { expectedVersion, target, expectedRevision };
  return invokeCommand<StagedUpdate>(CMD.UPDATES_BACKGROUND_DOWNLOAD, args);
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

/** 宿主当前已就绪的安装包；没有时为 `null`。Linux 上给了 `revision` 时只认这个修订号的那一份。 */
export function getStagedUpdate(revision?: number): Promise<StagedUpdate | null> {
  if (revision === undefined) return invokeCommand<StagedUpdate | null>(CMD.UPDATES_STAGED_GET);
  return invokeCommand<StagedUpdate | null>(CMD.UPDATES_STAGED_GET, { revision });
}

/**
 * 启动已就绪的 `version` 安装包；成功后宿主自己退出应用，由安装包把新版本重新打开。
 * Linux 上宿主交给更新安装小程序（会弹系统授权框），装好后宿主自己重启；没装上时以
 * `UPDATE_LINUX_*` 失败，应用照常运行。
 */
export function installStagedUpdate(version: string, revision?: number): Promise<void> {
  const args = revision === undefined ? { version } : { version, revision };
  return invokeCommand<void>(CMD.UPDATES_STAGED_INSTALL, args);
}
