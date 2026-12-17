/**
 * 流中断收尾用到的 metadata 键与发给模型的占位文案。
 *
 * 一轮被用户停止、出错断开，或界面重载导致前端再也收不到终止帧时，这一轮里还挂着
 * 「进行中」的卡片（压缩过程段、没有结果的工具调用）要收尾成「已中断」，下一轮重建历史时
 * 也要让模型知道这次调用为什么没有结果。
 */

/** 段 metadata 上的轮次结束时间（与 `renderTurns` 读取的键一致）。 */
export const TURN_ENDED_AT_META = "endedAt";

/** compact_status 段 metadata 上的中断标记：`status` 转 `failed`，再带上它以中性色展示。 */
export const COMPACT_INTERRUPTED_META = "interrupted";

/** 压缩过程段仍在进行的状态值。 */
export const COMPACT_STATUS_RUNNING = "running";

/** 压缩过程段的结束（失败 / 中断）状态值。 */
export const COMPACT_STATUS_FAILED = "failed";

/**
 * 工具调用的参数还没生成完整，这一轮就停了：sidecar 不会执行半截参数的调用。
 * 下一轮回放时 sidecar 解析不了这串参数会退回空参数，所以要明说参数不可信、需要重新发起。
 */
export const INTERRUPTED_PARTIAL_TOOL_RESULT_TEXT =
  "[调用未执行：参数还没生成完整，本轮就被停止（用户停止、连接断开或界面重载），" +
  "这次调用没有执行，回放出来的参数不完整、不可信。如仍需要，请重新发起一次参数完整的调用。]";

/** 参数已完整、但还没返回结果这一轮就停了：可能没执行，也可能已经部分生效。 */
export const INTERRUPTED_TOOL_RESULT_TEXT =
  "[调用被中断：本轮在这次调用返回结果前被停止（用户停止、连接断开或界面重载），" +
  "它可能没有执行，也可能已部分生效。先核实（读文件、查状态）再决定是否重试，不要原样重复调用。]";
