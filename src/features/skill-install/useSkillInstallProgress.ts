import { useEffect, useState } from "react";

import type { SkillInstallProgressPayload } from "../../platform/abilityEvents";
import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";

/** 挂载期间跟踪宿主最近一次 `skill_install_progress`（Q-75）；还没收到时为 null。 */
export function useSkillInstallProgress(): SkillInstallProgressPayload | null {
  const [progress, setProgress] = useState<SkillInstallProgressPayload | null>(null);
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    void listenHostEvent(EVENT.HOST.SKILL_INSTALL_PROGRESS, (event) => {
      if (!disposed) setProgress(event.payload);
    })
      .then((cleanup) => {
        if (disposed) {
          cleanup();
        } else {
          unlisten = cleanup;
        }
      })
      // 进度只是附加信息：订阅失败时退回不确定进度条，不影响安装本身。
      .catch((error: unknown) => {
        logger.warn(`Skill 安装进度订阅失败: ${String(error)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  return progress;
}
