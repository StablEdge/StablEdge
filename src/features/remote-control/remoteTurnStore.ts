import { create } from "zustand";

/**
 * 哪些渠道对话此刻正在被回答。
 *
 * 远端轮次跑在宿主里（headless），前端既没有它的 stream id 也收不到它的流式事件，所以
 * 「正在回答」这件事只能由宿主的 `channel_thread_changed` 事件告知。单独一个 store 而不
 * 是塞进 `chatStore.streamingByThread`：那张表的语义是"本机发起、可被停止键取消的流"，
 * 混进一条谁也停不掉的远端轮次会让停止键与运行态镜像都要额外分情况。
 *
 * 状态是易失的：宿主重启后没人再发 `busy: false`，但那时前端也一起重载了。
 */
interface RemoteTurnState {
  /** 正在被回答的渠道对话 id 集合（值恒为 `true`，只用来存在性判断）。 */
  busyThreads: Record<string, true>;
  setBusy: (threadId: string, busy: boolean) => void;
}

export const useRemoteTurnStore = create<RemoteTurnState>((set) => ({
  busyThreads: {},
  setBusy: (threadId, busy) =>
    set((state) => {
      if (busy) {
        if (state.busyThreads[threadId]) return state;
        return { busyThreads: { ...state.busyThreads, [threadId]: true } };
      }
      if (!state.busyThreads[threadId]) return state;
      const next = { ...state.busyThreads };
      delete next[threadId];
      return { busyThreads: next };
    }),
}));
