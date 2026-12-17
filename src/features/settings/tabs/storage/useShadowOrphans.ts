import { useCallback, useEffect, useState } from "react";
import type { ShadowOrphans } from "../../../../generated/commands";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";

/**
 * 可回收的无主影子仓库统计；`refreshKey` 变化时重新统计。
 * 统计失败时为 `null`（只是不显示入口，不打扰用户）。
 */
export function useShadowOrphans(refreshKey: number) {
  const [orphans, setOrphans] = useState<ShadowOrphans | null>(null);
  const scan = useCallback(async () => {
    try {
      setOrphans(await invokeCmd(CMD.SUBAGENT_SHADOW_ORPHANS_SCAN, {}));
    } catch {
      setOrphans(null);
    }
  }, []);
  useEffect(() => {
    void scan();
  }, [scan, refreshKey]);
  return { orphans, rescan: scan };
}

export function reclaimableCount(orphans: ShadowOrphans | null): number {
  return orphans ? orphans.failedCount + orphans.goneCount : 0;
}
