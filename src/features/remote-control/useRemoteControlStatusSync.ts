import { useEffect } from "react";
import { useFocusedInterval } from "../../shared/hooks/useFocusedInterval";
import {
  REMOTE_CONTROL_BACKGROUND_POLL_MS,
  useRemoteControlStatusStore,
} from "./remoteControlStatusStore";
import { CONNECTOR_STATUS_POLL_MS } from "./useConnectorStatus";

/**
 * 远端控制账号状态的常驻取数（挂在 `AppLayout`，经 `useRemoteControlHostEvents`）。
 *
 * 节奏：启动时取一次；窗口失焦即暂停，重新获得焦点时立刻补一次；之后不在远端控制页时每
 * `REMOTE_CONTROL_BACKGROUND_POLL_MS` 全量取一次，页面打开期间改成每 `CONNECTOR_STATUS_POLL_MS`
 * 只取变得快的几项（问题码、连接器、待放行），离开页面后回到慢档。
 */
export function useRemoteControlStatusSync(): void {
  const onPage = useRemoteControlStatusStore((state) => state.pageViewers > 0);
  const refresh = useRemoteControlStatusStore((state) => state.refresh);
  const refreshLive = useRemoteControlStatusStore((state) => state.refreshLive);

  useEffect(() => {
    // 主壳随账号作用域整体重建，这里挂载一次就对应一个账号。
    useRemoteControlStatusStore.getState().reset();
    void refresh();
  }, [refresh]);

  useFocusedInterval(
    onPage ? () => void refreshLive() : () => void refresh(),
    onPage ? CONNECTOR_STATUS_POLL_MS : REMOTE_CONTROL_BACKGROUND_POLL_MS,
  );
}

/** 一级页挂载期间登记自己：常驻轮询据此切快档。挂载时全量对一次账。 */
export function useRemoteControlPagePresence(): void {
  useEffect(() => {
    const store = useRemoteControlStatusStore.getState();
    store.enterPage();
    void store.refresh();
    return () => useRemoteControlStatusStore.getState().leavePage();
  }, []);
}
