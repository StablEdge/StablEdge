/**
 * Linux 应用内更新的宿主一侧（`commands::update_staging` 的 `updates_check` / `updates_package_identity`）。
 *
 * Linux 上检查、下载、安装都在宿主：界面不拿更新插件的句柄，只拿 {@link HostUpdate} 这份描述，
 * 下载和安装经 `./updateStaging` 交给宿主（安装由更新安装小程序做，会弹系统授权框）。
 * 两条命令只许主窗口调用；别的窗口在这里直接当作没有更新、认不出包类型。
 */
import type { HostUpdateInfo, PackageIdentity } from "../generated/commands";
import { LINUX_CMD } from "./linuxCommands";
import { invokeCommand } from "./invoke";
import { logger } from "./log";
import type { DownloadEvent } from "./updater";
import { isMainWindow } from "./windowIdentity";

export type { HostUpdateInfo, PackageIdentity };

/** 界面持有的「一个可以装的新版本」：更新插件的句柄，或者 Linux 上宿主给的 {@link HostUpdate}。 */
export interface AppUpdate {
  readonly version: string;
  readonly currentVersion: string;
  readonly body?: string;
  download(onEvent?: (event: DownloadEvent) => void): Promise<void>;
  install(): Promise<void>;
  close(): Promise<void>;
}

const HOST_UPDATE_NO_PLUGIN_INSTALL =
  "A host update is installed by the host, never by the updater plugin";

/**
 * 宿主查到的新版本。它没有插件那套下载、安装：调用方见到它必须改走宿主（`./updateStaging`），
 * 万一误调，两个方法直接失败，绝不落到插件自己的安装上。
 */
export class HostUpdate implements AppUpdate {
  readonly version: string;
  readonly currentVersion: string;
  readonly body?: string;
  /** 清单里的修订号；清单没带时为 `null`。下载、安装时原样传回，宿主据此核对是不是同一份包。 */
  readonly revision: number | null;

  constructor(info: HostUpdateInfo) {
    this.version = info.version;
    this.currentVersion = info.currentVersion;
    this.revision = info.revision;
    if (info.notes) this.body = info.notes;
  }

  download(): Promise<void> {
    return Promise.reject(new Error(HOST_UPDATE_NO_PLUGIN_INSTALL));
  }

  install(): Promise<void> {
    return Promise.reject(new Error(HOST_UPDATE_NO_PLUGIN_INSTALL));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

export function isHostUpdate(update: AppUpdate | null | undefined): update is HostUpdate {
  return update instanceof HostUpdate;
}

/** 让宿主查有没有新版本；没有时为 `null`。不是主窗口时不查，直接 `null`。 */
export async function checkHostUpdate(): Promise<HostUpdate | null> {
  if (!isMainWindow()) return null;
  const info = await invokeCommand<HostUpdateInfo | null>(LINUX_CMD.UPDATES_CHECK);
  return info ? new HostUpdate(info) : null;
}

/** 包类型和修订号在一次运行里不会变：查到一次就留着；查失败下次再查。 */
let identityRequest: Promise<PackageIdentity | null> | null = null;

/** 本机是哪种包装的、修订号是多少；不是主窗口、或宿主答不上来时为 `null`。 */
export function getPackageIdentity(): Promise<PackageIdentity | null> {
  if (!isMainWindow()) return Promise.resolve(null);
  identityRequest ??= invokeCommand<PackageIdentity | null>(
    LINUX_CMD.UPDATES_PACKAGE_IDENTITY,
  ).catch((error: unknown) => {
    identityRequest = null;
    logger.warn(`读取本机安装包类型失败，按认不出处理: ${String(error)}`);
    return null;
  });
  return identityRequest;
}
