import type { UpdatePolicy } from "../../api/updatePolicy";
import {
  ROLLOUT_PERCENT_FULL,
  ROLLOUT_PERCENT_NONE,
  UPDATE_MODE,
} from "../../api/updatePolicyConstants";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isInRollout } from "./rollout";

/** 这一版在本机怎么推：能不能退出时静默安装，有没有轮到自动推送。 */
export interface UpdateDelivery {
  silentInstall: boolean;
  inRollout: boolean;
}

/** 策略里最新版在本机怎么推，连同它说的是哪一版；用的时候要核对版本号。 */
export interface PolicyDelivery extends UpdateDelivery {
  version: string;
}

/** 没有新版本时的取值。 */
export const NO_UPDATE_DELIVERY: UpdateDelivery = { silentInstall: false, inRollout: true };

/** 策略读不到或对不上版本时的取值：只提示不静默、不限放量，和服务端加这两个字段之前一样。 */
const UNMATCHED_POLICY_DELIVERY: UpdateDelivery = { silentInstall: false, inRollout: true };

async function readDeviceId(): Promise<string> {
  try {
    return await invokeCmd(CMD.AUTH_GET_DEVICE_ID);
  } catch (error) {
    logger.warn(`读取设备 id 失败，这一版的放量按没轮到处理: ${String(error)}`);
    return "";
  }
}

/** 本机有没有轮到这一版的自动推送。不限和全停用不到设备 id，就不去读。 */
async function isThisDeviceInRollout(version: string, rolloutPercent: number): Promise<boolean> {
  const needsDeviceId =
    rolloutPercent > ROLLOUT_PERCENT_NONE && rolloutPercent < ROLLOUT_PERCENT_FULL;
  const deviceId = needsDeviceId ? await readDeviceId() : "";
  return isInRollout(deviceId, version, rolloutPercent);
}

/**
 * 服务端把最新版设成「只提示」时返回那个版本号，否则返回 `null`。
 * 只提示的版本不在应用内下载安装，版本号只能从策略里拿（更新清单这时不下发安装包）。
 */
export function notifyOnlyVersion(policy: UpdatePolicy | null): string | null {
  if (!policy || !policy.updateAvailable || policy.updateMode !== UPDATE_MODE.NOTIFY) return null;
  return policy.latestVersion || null;
}

/**
 * 按策略和本机设备 id 算出策略里那一版在本机怎么推；策略读不到、说没有更新或没带版本号时返回 `null`。
 * 要等设备 id 和哈希，所以和 updater 检查并行算好，检查结果回来以后只剩同步的 `deliveryForVersion`。
 */
export async function resolvePolicyDelivery(
  policy: UpdatePolicy | null,
): Promise<PolicyDelivery | null> {
  if (!policy || !policy.updateAvailable || !policy.latestVersion) return null;
  const version = policy.latestVersion;
  return {
    version,
    silentInstall: policy.silentInstall,
    inRollout: await isThisDeviceInRollout(version, policy.rolloutPercent),
  };
}

/**
 * 这两项是服务端按版本配的，只有策略里的最新版本号和要处理的版本号完全相同才采用，
 * 否则可能把别的版本的配置套到这一版上。
 */
export function deliveryForVersion(
  policyDelivery: PolicyDelivery | null,
  version: string,
): UpdateDelivery {
  if (!policyDelivery || policyDelivery.version !== version) return UNMATCHED_POLICY_DELIVERY;
  return { silentInstall: policyDelivery.silentInstall, inRollout: policyDelivery.inRollout };
}
