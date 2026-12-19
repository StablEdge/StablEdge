/**
 * Linux 应用内更新在界面这边的两处分岔：算更新通道、查有没有新版本。
 *
 * 只有通道是 Linux 时才走这里的宿主那条路；Windows / macOS 原样调用原来的函数，
 * 不多一次等待、不多一个参数。
 */
import {
  LINUX_UNKNOWN_UPDATE_TARGET,
  LINUX_UPDATE_TARGET_PREFIX,
  UPDATE_TARGET,
} from "../../api/updatePolicyConstants";
import type { UpdateTarget } from "../../api/updateTarget";
import {
  checkHostUpdate,
  getPackageIdentity,
  isHostUpdate,
  type AppUpdate,
} from "../../platform/hostUpdate";
import { checkForAppUpdate } from "../../platform/updater";

/** 这个通道是不是 Linux 的（检查、下载、安装都在宿主）。 */
export function isHostUpdateTarget(target: string): boolean {
  return target === UPDATE_TARGET.LINUX || target.startsWith(LINUX_UPDATE_TARGET_PREFIX);
}

/**
 * Linux：通道换成宿主认出的包类型（`linux-deb` / `linux-rpm`），认得出时带上修订号；
 * 宿主答不上来时用 `linux-unknown`，不带修订号。
 */
export async function hostUpdateTarget(base: UpdateTarget): Promise<UpdateTarget> {
  const identity = await getPackageIdentity();
  const target = identity?.target ?? LINUX_UNKNOWN_UPDATE_TARGET;
  const revision = identity?.revision ?? null;
  return revision === null ? { ...base, target } : { ...base, target, revision };
}

/** 检查和开窗刷新配图共用：Linux 换成宿主认出的通道，别的平台原样返回、不多等。 */
export async function resolveUpdateTarget(base: UpdateTarget): Promise<UpdateTarget> {
  return isHostUpdateTarget(base.target) ? hostUpdateTarget(base) : base;
}

/**
 * Linux 更新框里两边的修订号：本机包的、新包的，谁认不出就是 `null`。`version` 是新包的版本号：
 * 只在它和更新框要显示的版本对得上时才用（{@link revisionsFor}），上一次检查留下的不会套到别的版本上。
 */
export interface PackageRevisions {
  version: string;
  current: number | null;
  latest: number | null;
}

/**
 * 只升修订号时（0.4.6-1 → 0.4.6-2）更新框里版本号一模一样，得带上包号才看得出差别。
 * 只有宿主查到的更新（Linux）有修订号，别的平台为 `null`、显示不变。
 */
export function packageRevisionsOf(
  target: UpdateTarget,
  update: AppUpdate,
): PackageRevisions | null {
  if (!isHostUpdate(update)) return null;
  return { version: update.version, current: target.revision ?? null, latest: update.revision };
}

/** 这份修订号是不是属于要显示的新版本；不是就当没有。 */
export function revisionsFor(
  revisions: PackageRevisions | null | undefined,
  latestVersion: string | null,
): PackageRevisions | null {
  return revisions && revisions.version === latestVersion ? revisions : null;
}

/** 更新框里的版本写法：`v0.4.6`，认得出修订号时 `v0.4.6-2`。 */
export function versionLabel(version: string, revision: number | null | undefined): string {
  return revision === null || revision === undefined ? `v${version}` : `v${version}-${revision}`;
}

/** 查有没有新版本：Linux 问宿主，别的平台用更新插件（参数和原来一样只有通道）。 */
export function checkUpdateForTarget(target: string): Promise<AppUpdate | null> {
  return isHostUpdateTarget(target) ? checkHostUpdate() : checkForAppUpdate(target);
}
