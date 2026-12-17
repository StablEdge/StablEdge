/**
 * 后台（非阻断）压缩的前后端约定值。与 sidecar
 * `python/app/agent/context/background_compact_constants.py` 保持一致（非阻断式上下文压缩设计 §5.1）。
 */

/** `cut_anchor` 的两种形态：历史消息的 segment 序号，或本轮模型迭代 id。 */
export const CUT_ANCHOR_SEQ_KEY = "seq";
export const CUT_ANCHOR_MODEL_ITERATION_KEY = "model_iteration_id";

/** `compact_applied` 里换入后原样保留的尾部消息条数。 */
export const MESSAGES_RETAINED_KEY = "messages_retained";
