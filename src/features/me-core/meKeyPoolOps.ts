/**
 * Key 池（P-014 #2 / P-016 #4）：一家服务商可以放多把 Key，按列表顺序用，一把失败换下一把（核心负责轮换）。
 * 界面只做加一把、单测一把、停用 / 启用一把、删一把。明文只进钥匙串。
 */
import { logger } from "../../platform/log";
import { createKey, deleteKey, meKeyDelete, meKeySet } from "./meCoreApi";
import type { MeKey } from "./meCoreTypes";
import { meKeyRef, parseMeKeyRef } from "./meProviderSetup";

/** 本应用写的 Key 里最大的序号 + 1；序号不是数字的忽略。 */
export function nextKeySlot(providerId: string, keys: MeKey[]): string {
  const used = keys
    .map((key) => parseMeKeyRef(key.key_ref))
    .filter((parts): parts is [string, string] => parts?.[0] === providerId)
    .map(([, slot]) => Number.parseInt(slot, 10))
    .filter((n) => Number.isFinite(n));
  return String(used.length ? Math.max(...used) + 1 : 1);
}

/** 列表上的名字：本应用写的写「Key 序号」，别的（用户手写的 env: 等）原样显示引用。 */
export function keyLabel(key: MeKey): { slot: string | null; ref: string } {
  const parts = parseMeKeyRef(key.key_ref);
  return { slot: parts ? parts[1] : null, ref: key.key_ref };
}

/** 加一把：先写钥匙串，再把引用加进配置。返回 key_ref（供单测这把）。 */
export async function addMeProviderKey(
  providerId: string,
  keys: MeKey[],
  secret: string,
): Promise<string> {
  const slot = nextKeySlot(providerId, keys);
  await meKeySet(providerId, slot, secret.trim());
  const keyRef = meKeyRef(providerId, slot);
  await createKey(providerId, keyRef);
  return keyRef;
}

/** 删一把：先删配置里的引用，再删本应用写进钥匙串的明文（失败只记日志，下次同序号写入会覆盖）。 */
export async function removeMeProviderKey(providerId: string, keyRef: string): Promise<void> {
  await deleteKey(providerId, keyRef);
  const parts = parseMeKeyRef(keyRef);
  if (parts?.[0] !== providerId) return;
  await meKeyDelete(parts[0], parts[1]).catch((error: unknown) =>
    logger.warn("[me-core] keychain cleanup failed", { provider: parts[0], slot: parts[1], error }),
  );
}
