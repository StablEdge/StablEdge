/** 派发白名单测试共用的假数据。 */
import type { DispatchAllowlistEntry, DispatchAllowlistView } from "../../../generated/commands";

/** 宿主归一后的写法：32 位小写十六进制。 */
export const ZHOU_UUID = "3f2a9c0b7d1e4a5f8b6c0d9e1f2a3b4c";
/** 同一个人在同事名册里的写法：带连字符、大写。 */
export const ZHOU_UUID_DASHED = "3F2A9C0B-7D1E-4A5F-8B6C-0D9E1F2A3B4C";
export const LIN_UUID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

export function allowlistEntry(
  patch: Partial<DispatchAllowlistEntry> = {},
): DispatchAllowlistEntry {
  return {
    userUuid: ZHOU_UUID,
    name: "周岚",
    expiresAt: null,
    expired: false,
    active: true,
    addedAt: 1_794_700_000_000,
    ...patch,
  };
}

export function allowlistView(
  entries: DispatchAllowlistEntry[] = [allowlistEntry()],
  maxActive = 50,
): DispatchAllowlistView {
  return { entries, maxActive };
}
