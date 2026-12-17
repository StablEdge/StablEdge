/**
 * 用量环 / 详情面板上的两条压缩线（占模型窗口的比例，非阻断式上下文压缩设计 §4.2 / §5.4）。
 *
 * - 软线：跨过后在后台整理上下文，不打断当前回复；
 * - 硬线：到线还没整理好就同步压缩（等待）。
 *
 * 取值必须与 `python/app/agent/context/config.py` 的 `BACKGROUND_COMPACT_SOFT_RATIO` /
 * `AUTOCOMPACT_TRIGGER_RATIO`（Complex：`COMPLEX_*`）一致，由 `test_compact_thresholds_parity.py` 守护。
 */

export const COMPACT_SOFT_RATIO = 0.7;
export const COMPACT_HARD_RATIO = 0.85;
export const COMPLEX_COMPACT_SOFT_RATIO = 0.6;
export const COMPLEX_COMPACT_HARD_RATIO = 0.75;

/** Complex（harness）主对话的用量模式签名；其余主对话按 Lite 的线。 */
export const COMPLEX_MODE_SIGNATURE = "agent:complex";

export interface CompactThresholds {
  soft: number;
  hard: number;
}

export function compactThresholds(modeSignature?: string): CompactThresholds {
  return modeSignature === COMPLEX_MODE_SIGNATURE
    ? { soft: COMPLEX_COMPACT_SOFT_RATIO, hard: COMPLEX_COMPACT_HARD_RATIO }
    : { soft: COMPACT_SOFT_RATIO, hard: COMPACT_HARD_RATIO };
}
