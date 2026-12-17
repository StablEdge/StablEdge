import { create } from "zustand";
import type { VoiceAsrCapability } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { VOICE_CAPABILITY_TTL_MS } from "./constants";

export type { VoiceAsrCapability };
export type VoiceAsrUnavailableReason = NonNullable<VoiceAsrCapability["reason"]>;

/** 宿主命令本身不报错；调用层面的意外（如命令不存在）也折成「其它原因」。 */
const FALLBACK: VoiceAsrCapability = { available: false, reason: "other" };

interface VoiceCapabilityState {
  capability: VoiceAsrCapability | null;
  fetchedAt: number;
  loading: boolean;
  /** 读能力声明：缓存未过期且不强制时直接用缓存；并发调用共用同一次请求。 */
  load: (force?: boolean) => Promise<VoiceAsrCapability>;
}

let inflight: Promise<VoiceAsrCapability> | null = null;

/**
 * 听写可用性（只看服务端能力声明的 `enabled`，个人用户同样可用）。输入框据此显示或隐藏
 * 麦克风，设置页据此写不可用原因。
 */
export const useVoiceCapability = create<VoiceCapabilityState>()((set, get) => ({
  capability: null,
  fetchedAt: 0,
  loading: false,
  load: (force = false) => {
    const { capability, fetchedAt } = get();
    if (!force && capability && Date.now() - fetchedAt < VOICE_CAPABILITY_TTL_MS) {
      return Promise.resolve(capability);
    }
    if (inflight && !force) return inflight;
    set({ loading: true });
    const request = invokeCmd(CMD.VOICE_ASR_CAPABILITY, { refresh: force })
      .catch(() => FALLBACK)
      .then((next) => {
        if (inflight === request) inflight = null;
        set({ capability: next, fetchedAt: Date.now(), loading: false });
        return next;
      });
    inflight = request;
    return request;
  },
}));

/** 测试用：清掉缓存与进行中的请求。 */
export function resetVoiceCapabilityForTests(): void {
  inflight = null;
  useVoiceCapability.setState({ capability: null, fetchedAt: 0, loading: false });
}
