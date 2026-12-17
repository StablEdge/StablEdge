/**
 * 专注盯梢的宿主事件接线：AppShell 挂一次。宿主广播给所有窗口，各窗口的
 * `focusStore` 只认领自己开的盯梢（按 `watch_id`），专注对话不在当前页面时也照常记录，
 * 认领到的变化再交给 `focusAutoTurn` 攒批发专注轮次。终端命中由 `focusTerminalStore` 认领，
 * 走同一条攒批；日志文件的事件由 `focusFileStore` 认领，新一类报错也进这条攒批。远程投送
 * 绑定的会话来话由 `focusRemoteRelay` 认领。
 */
import { useEffect } from "react";
import { EVENT } from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import {
  installFocusAutoTurns,
  noteFocusChange,
  noteFocusFileHit,
  noteFocusTerminalTrigger,
} from "./focusAutoTurn";
import { useFocusFileStore } from "./focusFileStore";
import { useFocusStore } from "./focusStore";
import { handleRemoteInbound, installFocusRemoteRelay } from "./focusRemoteRelay";
import { useFocusTerminalStore } from "./focusTerminalStore";

export function useFocusHostEvents(): void {
  useEffect(() => {
    let disposed = false;
    const unlistens: UnlistenFn[] = [installFocusAutoTurns(), installFocusRemoteRelay()];
    // 窗口关掉或重载后没人再认领这些盯梢，留着只会一直取帧、壁纸也换不回来。
    const stopOnUnload = () => void useFocusStore.getState().stopAll();
    window.addEventListener("beforeunload", stopOnUnload);
    unlistens.push(() => window.removeEventListener("beforeunload", stopOnUnload));

    void (async () => {
      const onChange = await listenHostEvent(EVENT.HOST.FOCUS_CHANGE, (event) => {
        const threadKey = useFocusStore.getState().handleChange(event.payload);
        if (threadKey) noteFocusChange(threadKey, event.payload.watch_id);
      });
      const onStopped = await listenHostEvent(EVENT.HOST.FOCUS_WATCH_STOPPED, (event) => {
        if (useFocusTerminalStore.getState().handleStopped(event.payload)) return;
        if (useFocusFileStore.getState().handleStopped(event.payload)) return;
        useFocusStore.getState().handleStopped(event.payload);
      });
      const onTrigger = await listenHostEvent(EVENT.HOST.FOCUS_TERMINAL_TRIGGER, (event) => {
        const threadKey = useFocusTerminalStore.getState().handleTrigger(event.payload);
        if (threadKey) noteFocusTerminalTrigger(threadKey, event.payload.watch_id);
      });
      const onRemote = await listenHostEvent(EVENT.HOST.FOCUS_REMOTE_INBOUND, (event) =>
        handleRemoteInbound(event.payload),
      );
      const onFile = await listenHostEvent(EVENT.HOST.FOCUS_FILE_EVENT, (event) => {
        const claimed = useFocusFileStore.getState().handleEvent(event.payload);
        if (claimed?.fresh) noteFocusFileHit(claimed.threadKey, event.payload.watch_id);
      });
      const all = [onChange, onStopped, onTrigger, onRemote, onFile];
      if (disposed) {
        all.forEach((fn) => fn());
        return;
      }
      unlistens.push(...all);
    })();

    return () => {
      disposed = true;
      unlistens.forEach((fn) => fn());
    };
  }, []);
}
