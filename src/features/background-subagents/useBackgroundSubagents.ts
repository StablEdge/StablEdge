/** 后台子代理轮询的挂载点：AppShell 挂一次，换页也不停，结论到了照样能唤醒主 agent。 */
import { useEffect } from "react";
import { installBackgroundSubagentPoller } from "./backgroundSubagentPoller";
import { installOrphanWorkerReconcile } from "./orphanWorkers";
import { installSleepThreadCleanup } from "./sleepThreadCleanup";

export function useBackgroundSubagents(): void {
  useEffect(() => {
    const stopPolling = installBackgroundSubagentPoller();
    const stopReconcile = installOrphanWorkerReconcile();
    const stopSleepCleanup = installSleepThreadCleanup();
    return () => {
      stopPolling();
      stopReconcile();
      stopSleepCleanup();
    };
  }, []);
}
