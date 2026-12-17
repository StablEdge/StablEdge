"""Context management configuration constants."""

from __future__ import annotations

# 模型档案里没有窗口时按 128K 估算（维护者 12-13 代用户定）。前端用量环的兜底分母
# （src/stores/modelCatalog.ts 的 DEFAULT_CONTEXT_WINDOW_TOKENS）用同一个值，两端必须同步改。
DEFAULT_CONTEXT_WINDOW = 128_000
# 自动压缩触发比例：用量达窗口 85%（即剩余 15%）时触发。取代旧的固定
# 13_000 token 预留——固定值在大窗口下触发过晚（中文 token 低估时尤甚），
# 比例口径落在需求给定的「剩余 10%-15%」区间安全端。前端 historyBuilder.ts
# 的字符裁剪兜底使用同一比例，两端必须同步改。
AUTOCOMPACT_TRIGGER_RATIO = 0.85
# Complex Executor 需要给工具调用、显式提交和整改消息预留更大空间。
COMPLEX_AUTOCOMPACT_TRIGGER_RATIO = 0.75
# 子代理：operator 与 Complex 同样要给工具调用留空间；researcher 与主对话相同。
OPERATOR_AUTOCOMPACT_TRIGGER_RATIO = COMPLEX_AUTOCOMPACT_TRIGGER_RATIO
RESEARCHER_AUTOCOMPACT_TRIGGER_RATIO = AUTOCOMPACT_TRIGGER_RATIO
HARNESS_CHECKPOINT_MAX_CHARS = 8_000

MAX_CONSECUTIVE_COMPACT_FAILURES = 3

# 压缩 LLM 调用超时（秒）。900s 对齐三端 15 分钟超时链——压缩本身失败会
# 触发保守降级（只剩用户消息,即「失忆」），必须给足预算。
COMPACT_LLM_TIMEOUT_SECONDS = 900
# 沿用主请求前缀压缩时，未压缩历史之外要留出的 token：压缩指令约 2k + 摘要输出与思考。
# 放不下（小窗口模型、上一轮已撞上限）就退回独立摘要请求。
MAIN_PREFIX_COMPACT_HEADROOM_TOKENS = 16_000

# --- 后台（非阻断）压缩，见 docs/mode/非阻断式上下文压缩设计.md §4.2 ---
# 软线：用量达到窗口的该比例时启动后台压缩任务；上面的 *_AUTOCOMPACT_TRIGGER_RATIO 是硬线。
# 两线都乘模型设置里配置的 context_window，不另设有效窗口。
BACKGROUND_COMPACT_SOFT_RATIO = 0.70
COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO = 0.60
# 硬线 → 软线；不在表里的硬线（子代理、带记忆 Fork 等自定义线）取「硬线 - 主对话两线间距」。
BACKGROUND_COMPACT_SOFT_BY_HARD: dict[float, float] = {
    AUTOCOMPACT_TRIGGER_RATIO: BACKGROUND_COMPACT_SOFT_RATIO,
    COMPLEX_AUTOCOMPACT_TRIGGER_RATIO: COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO,
}
# 后台换入后的整段上下文 = 固定开销（system + 工具定义）+ 摘要与附件 + 原样保留的尾部，三者之和要落在目标落点以下。
# 尾部预算 = min(窗口 × COMPACT_RETAINED_TAIL_RATIO, 手动压缩的 tail_cap, 落点 − COMPACT_SPLICE_RESERVED_TOKENS − 固定开销)，
# 落点：自动后台整理取 background_target_ratio，手动压缩沿用软线；固定开销 = 本次 tokens_before − 全部消息的
# 校准后估算（取非负；拿不到真实用量时为 0）。落点 − 预留 − 固定开销 ≤ 0（小窗口）时预算为 0，只留最后一次迭代。
# 旧口径以软线为上界：80k 窗口、固定开销 38.5k 联调换入后 55.4k，只比软线低约 600，再读两三段就撞硬线，
# 后台整理每轮只触发一次，于是退回同步压缩。
# 目标落点（2026-10-29 定在窗口 50%～55%，取下沿）：距软线 20 个点、距硬线 35 个点，换入后还能读若干段大结果
# 才再碰软线。Complex / operator（软线 0.60、硬线 0.75）保持同样两段余量取 0.40。
BACKGROUND_COMPACT_TARGET_RATIO = 0.50
COMPLEX_BACKGROUND_COMPACT_TARGET_RATIO = 0.40
BACKGROUND_COMPACT_TARGET_BY_HARD: dict[float, float] = {
    AUTOCOMPACT_TRIGGER_RATIO: BACKGROUND_COMPACT_TARGET_RATIO,
    COMPLEX_AUTOCOMPACT_TRIGGER_RATIO: COMPLEX_BACKGROUND_COMPACT_TARGET_RATIO,
}
# 尾部最多占窗口的比例：大窗口下固定开销占比小，按比例封顶，避免原样保留几万 token 的旧工具结果。
COMPACT_RETAINED_TAIL_RATIO = 0.15
# 用户点「压缩」时尾部预算的上限（token，与上面的 15% 取较小者）。手动轮没有真实 usage，按字符估算的历史常远小于
# 15% 窗口，沿用 15% 会切在第 1 条、什么都没压。用户主动要压缩，只应原样保留最近约一次迭代（工具调用 + 中等结果约
# 6k 字符）；最后一次迭代本身更大时 select_cut 仍整段保留它，整段历史都不足这个量时交回同步压缩。
MANUAL_COMPACT_TAIL_TOKENS = 2_000
# 选切点时给摘要预留的 token：压缩提示词要求约 4k token，按字符 / 3 估算英文会偏高，再留一倍超写余量。
COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS = 8_000
# 给附件预留的 token：常见是一个技能重注入（上限 5k token）或 Harness checkpoint（8k 字符约 2.7k token）。
COMPACT_SPLICE_ATTACHMENTS_RESERVED_TOKENS = 8_000
# 「摘要 + 附件」合计预留，与主前缀压缩的输出余量同量级。
COMPACT_SPLICE_RESERVED_TOKENS = COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS + COMPACT_SPLICE_ATTACHMENTS_RESERVED_TOKENS
# 到硬线时等待在途后台任务的上限（秒）。2026-10-25 暂定，待 P0 联调按摘要耗时 P95 压测后调整。
BACKGROUND_COMPACT_HARD_WAIT_SECONDS = 30
# 切点 assistant 消息没有工具调用时，压缩指令里引用其正文的字符数。
COMPACT_CUT_QUOTE_CHARS = 160
# 后台摘要不重试：瞬时错误直接放弃本次，不与主请求争重试配额（空退避序列 = 0 次重试）。
BACKGROUND_COMPACT_RETRY_BACKOFF_SECONDS: tuple[float, ...] = ()


def background_soft_ratio(hard_ratio: float) -> float:
    """硬线对应的后台压缩软线。"""
    soft = BACKGROUND_COMPACT_SOFT_BY_HARD.get(hard_ratio)
    if soft is not None:
        return soft
    return max(0.0, hard_ratio - (AUTOCOMPACT_TRIGGER_RATIO - BACKGROUND_COMPACT_SOFT_RATIO))


def background_target_ratio(hard_ratio: float) -> float:
    """硬线对应的后台整理换入落点；不在表里的硬线取「硬线 − 主对话硬线到落点的间距」，且不高于软线。"""
    target = BACKGROUND_COMPACT_TARGET_BY_HARD.get(hard_ratio)
    if target is None:
        target = hard_ratio - (AUTOCOMPACT_TRIGGER_RATIO - BACKGROUND_COMPACT_TARGET_RATIO)
    return max(0.0, min(target, background_soft_ratio(hard_ratio)))


# --- 字符估算的会话内校准（token_calibration）---
# 比例 = 相邻两次主请求的真实 prompt 增量 / 其间新增消息的字符估算（CHARS_PER_TOKEN=3）。中文工具结果实测约 1.1 字符/token，
# 比例约 2.7；不校准时低估量全部变成虚高的固定开销，压缩卡片的 after 偏高、换入后被误判仍超硬线。
# 默认 1.0：没有样本时与只按字符估算的旧口径完全一致。
TOKEN_ESTIMATE_DEFAULT_RATIO = 1.0
# 下限对应约 4 字符/token（英文代码），上限约 0.75 字符/token（密集中文）；超出多半是系统提示或工具集变化的噪声。
TOKEN_ESTIMATE_MIN_RATIO = 0.75
TOKEN_ESTIMATE_MAX_RATIO = 4.0
# EWMA 新样本权重：首个样本直接采用（从默认 1.0 慢慢爬到 2.7 要五六次请求），之后平滑掉单次噪声。
TOKEN_ESTIMATE_EWMA_ALPHA = 0.3
# 增量估算低于该值（约 1500 字符）不采样：请求间 system reminder 等几百 token 的波动会主导比例。
TOKEN_ESTIMATE_MIN_SAMPLE_TOKENS = 500
# 进程内跨轮种子（会话 × 模型）的条数上限，按最近使用淘汰。
TOKEN_ESTIMATE_SEED_CAPACITY = 256
# agent state 里的校准记录键（子代理实例记忆同样持久化）。
TOKEN_ESTIMATE_STATE_KEY = "token_estimate_calibration"


# --- Microcompaction (pre-compaction tool-result dehydration) ---
# 历史 ToolMessage 超过此字符上限时，在送入压缩摘要前会被脱水成
# “摘要占位 + 前后预览 + tool_call_id + 长度信息”，避免单个超大 tool
# 输出（如 broad grep）撑爆摘要请求或主上下文。
MICROCOMPACT_TOOL_RESULT_MAX_CHARS = 8_000
# 脱水时保留的头/尾预览字符数（各自）。
MICROCOMPACT_TOOL_RESULT_PREVIEW_CHARS = 1_500
# 最近 N 条消息不参与脱水，保护即时工作上下文。
MICROCOMPACT_RECENT_PROTECTED_MESSAGES = 6

# --- 摘要请求预算 ---
# 摘要请求最多纳入的历史消息条数。
SUMMARY_REQUEST_MAX_MESSAGES = 200
# 摘要请求可占用上下文窗口的比例（按 token 计），避免 128k 模型仍塞入
# 400k chars。
SUMMARY_REQUEST_WINDOW_RATIO = 0.5
# 估算字符→token 的保守换算系数（与 tokens.CHARS_PER_TOKEN 对齐）。
SUMMARY_REQUEST_CHARS_PER_TOKEN = 3
# 摘要请求字符预算下限/上限，防止极小或极大窗口推导出失衡的预算。
SUMMARY_REQUEST_MIN_CHARS = 60_000
SUMMARY_REQUEST_MAX_CHARS = 400_000


def summary_request_char_budget(context_window: int) -> int:
    """Derive the summary-request char budget from the model context window.

    Scales with the window (so small models don't receive oversized summary
    inputs) but is clamped between a floor and ceiling for stability.
    """
    raw = int(context_window * SUMMARY_REQUEST_WINDOW_RATIO * SUMMARY_REQUEST_CHARS_PER_TOKEN)
    return max(SUMMARY_REQUEST_MIN_CHARS, min(SUMMARY_REQUEST_MAX_CHARS, raw))
