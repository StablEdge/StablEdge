/**
 * 版本说明的已读规则（纯函数，消息中心设计稿 11-03 第五节「版本说明点开那一条才算已读」）。
 *
 * 已读水位沿用偏好 `announce.lastSeenVersion`：严格高于水位的版本算未读。
 * - 点开一条：水位推到 max(水位, 这一条)，不会因为点开旧版本把水位拉低；
 * - 「全部已读」：水位推到最新一条；
 * - 打开面板、切换筛选都不动水位（旧逻辑「打开面板即清零」已按设计稿删除）。
 * 全新安装的静默基线仍由 announcementStore.init 写入，这里不管。
 */
import { isNewerVersion, maxVersion } from "./semver";

interface VersionLike {
  version: string;
}

/** 点开 `opened` 之后的水位；当前没有水位时直接取 `opened`。 */
export function releaseReadWatermark(current: string | null, opened: string): string {
  return current === null ? opened : maxVersion(current, opened);
}

/** 这一条在水位下是否未读；水位未知（尚未初始化）时一律按已读处理，不出红点。 */
export function isReleaseUnread(version: string, watermark: string | null): boolean {
  return watermark !== null && isNewerVersion(version, watermark);
}

export function releaseUnreadCount(
  entries: readonly VersionLike[],
  watermark: string | null,
): number {
  return entries.filter((entry) => isReleaseUnread(entry.version, watermark)).length;
}

/** 「全部已读」后的水位：推到所有条目里最高的版本；没有条目时保持原样。 */
export function releaseReadAllWatermark(
  current: string | null,
  entries: readonly VersionLike[],
): string | null {
  return entries.reduce<string | null>(
    (watermark, entry) => releaseReadWatermark(watermark, entry.version),
    current,
  );
}
