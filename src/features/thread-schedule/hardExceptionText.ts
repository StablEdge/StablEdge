/**
 * 硬例外 kind 的可读名，确认卡（F1）与任务中心收件箱 / 系统通知（F2）共用这一套 key：
 * `chat` namespace 的 `thread_schedule.hardException.<kind>`。kind 闭集是 `HARD_EXCEPTION_KIND`
 * （sidecar `schedule_card.HARD_EXCEPTIONS` 镜像，锁值见 `hardExceptionKinds.parity.test.ts`），
 * 闭集外的 kind 一律显示「其他：<kind>」。调用方不论自己在哪个 namespace，都在这里显式带上 `ns`。
 */
import { HARD_EXCEPTION_KIND } from "./constants";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 硬例外文案所在的 namespace。 */
export const HARD_EXCEPTION_I18N_NS = "chat";
/** 每个 kind 一条：`<前缀><kind>`。 */
export const HARD_EXCEPTION_KEY_PREFIX = "thread_schedule.hardException.";
/** 闭集外的 kind（插值参数 `kind`）。 */
export const HARD_EXCEPTION_OTHER_KEY = `${HARD_EXCEPTION_KEY_PREFIX}other`;

const KNOWN_KINDS: readonly string[] = Object.values(HARD_EXCEPTION_KIND);

export function isKnownHardExceptionKind(kind: string): boolean {
  return KNOWN_KINDS.includes(kind);
}

/** 已知 kind 的文案 key（闭集外的 kind 用 `HARD_EXCEPTION_OTHER_KEY`）。 */
export function hardExceptionKey(kind: string): string {
  return `${HARD_EXCEPTION_KEY_PREFIX}${kind}`;
}

/** 一个 kind 的可读名：已知 kind 用各自文案，其余显示「其他：<kind>」。 */
export function hardExceptionKindLabel(t: Translate, kind: string): string {
  if (!isKnownHardExceptionKind(kind)) {
    return t(HARD_EXCEPTION_OTHER_KEY, { ns: HARD_EXCEPTION_I18N_NS, kind });
  }
  return t(hardExceptionKey(kind), { ns: HARD_EXCEPTION_I18N_NS });
}
