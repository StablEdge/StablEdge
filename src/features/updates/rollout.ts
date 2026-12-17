import {
  ROLLOUT_BUCKET_COUNT,
  ROLLOUT_HASH_ALGORITHM,
  ROLLOUT_KEY_SEPARATOR,
  ROLLOUT_PERCENT_FULL,
  ROLLOUT_PERCENT_NONE,
} from "../../api/updatePolicyConstants";

/**
 * 设备在某个目标版本下的桶号（0～99）：对「设备 id + 分隔符 + 版本号」做 SHA-256，
 * 取前 4 字节按大端无符号整数对桶数取余。同一台设备、同一个版本，每次算出来都一样。
 */
export async function rolloutBucket(deviceId: string, version: string): Promise<number> {
  const key = new TextEncoder().encode(`${deviceId}${ROLLOUT_KEY_SEPARATOR}${version}`);
  const digest = await crypto.subtle.digest(ROLLOUT_HASH_ALGORITHM, key);
  return new DataView(digest).getUint32(0) % ROLLOUT_BUCKET_COUNT;
}

/**
 * 这台设备有没有轮到这一版的自动更新。
 * 不限（100）和全停（0）不用算哈希；拿不到设备 id 又在限量时按没轮到处理，宁可晚一点拿到新版。
 */
export async function isInRollout(
  deviceId: string,
  version: string,
  rolloutPercent: number,
): Promise<boolean> {
  if (rolloutPercent >= ROLLOUT_PERCENT_FULL) return true;
  if (rolloutPercent <= ROLLOUT_PERCENT_NONE) return false;
  if (deviceId.length === 0) return false;
  return (await rolloutBucket(deviceId, version)) < rolloutPercent;
}
