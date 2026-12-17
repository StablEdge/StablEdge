"""proxy 层与 desktopAgentBackend 对齐的 thinking wire 常量（单一来源）。

这些值是 sidecar → desktopAgentBackend 的契约字面量，真源是后端
``models/model_hub/constants.py`` 的 ``THINKING_TYPE_*``。sidecar 侧在此单点
声明，避免 ``params.thinking`` 的键名 / 取值散落到 agent 节点与 proxy 序列化
两处（工程化要求 §1.2 零魔法值 / §5.2 跨进程契约单一来源）。
"""

from __future__ import annotations

#: ``params.thinking`` 的键名，也是 agent 节点经 LangChain ``.bind()`` 注入到
#: LLM 调用 kwargs 的键名；与后端 ``_prepare_chat_model`` 读取的 params key 一致。
PARAM_THINKING = "thinking"

#: ``params.reasoning_effort`` 的键名，agent 节点经 ``.bind()`` 注入；
#: 与后端 ``_prepare_chat_model`` 读取的 params key 一致。
PARAM_REASONING_EFFORT = "reasoning_effort"

#: 开启深度思考的取值；必须与后端 ``THINKING_TYPE_ENABLED`` 字面一致，
#: 经 ``normalize_thinking`` 归一为 ``{"type": "enabled"}``。
THINKING_ENABLED = "enabled"

#: 关闭深度思考的取值；必须与后端 ``THINKING_TYPE_DISABLED`` 字面一致，
#: 经 ``normalize_thinking`` 归一为 ``{"type": "disabled"}``。
THINKING_DISABLED = "disabled"

# ----- 输出上限截断（P-040c） -----
#: sidecar 内部统一的「写到输出上限」结束原因。
STOP_REASON_MAX_TOKENS = "max_tokens"
#: 各协议里「写到输出上限」的同义值（小写，比较时不分大小写），读入时一律归一成 ``STOP_REASON_MAX_TOKENS``。
#: MH 出口还没统一归一（12-14 MH 回复），归一做好之前 sidecar 自己认这几种。
TRUNCATION_STOP_REASONS = frozenset({"max_tokens", "length", "max_output_tokens", "model_context_window_exceeded"})
#: 请求体顶层字段：截断时怎么收尾。``done`` = 照常发 done（带 stop_reason / usage / thinking_blocks），
#: 缺省或 ``error`` = 发 ``max_tokens_truncated`` 错误帧（老口径）。DAB 与本地核心翻译层同一口径。
MAX_TOKENS_STOP_FIELD = "max_tokens_stop"
MAX_TOKENS_STOP_DONE = "done"
#: 本次回复的结束原因挂在 ``AIMessage.response_metadata`` 的这个键上（流式 done 与非流式同一个键）。
RESPONSE_META_STOP_REASON = "stop_reason"
#: 非流式响应里可能携带结束原因的字段：DAB 在 ``choices[0].finish_reason``，本地核心在顶层 ``stop_reason``。
GENERATE_FINISH_REASON_FIELD = "finish_reason"

# ----- 内容块 type（Anthropic 兼容 wire，DAB 原样透传） -----
#: 明文思考块；``thinking`` 可能为空串或缺省（仅携带 ``signature`` 的签名块）。
CONTENT_BLOCK_THINKING = "thinking"
#: 流式思考增量块。
CONTENT_BLOCK_THINKING_DELTA = "thinking_delta"
#: 上游加密隐藏的思考块：只有不透明 ``data``（可带 ``signature``），无可展示文本。
#: 回放给 DAB 时必须逐字节原样带回，不得过滤 / 压缩 / 截断。
CONTENT_BLOCK_REDACTED_THINKING = "redacted_thinking"
#: 正文文本块与其流式增量。
CONTENT_BLOCK_TEXT = "text"
CONTENT_BLOCK_TEXT_DELTA = "text_delta"
#: 思考类块（明文 / 增量 / 隐藏）的 type 集合。
THINKING_CONTENT_BLOCK_TYPES = frozenset(
    {CONTENT_BLOCK_THINKING, CONTENT_BLOCK_THINKING_DELTA, CONTENT_BLOCK_REDACTED_THINKING}
)
#: 内容块字段名。
BLOCK_FIELD_TYPE = "type"
BLOCK_FIELD_THINKING = "thinking"
BLOCK_FIELD_TEXT = "text"
BLOCK_FIELD_DATA = "data"
BLOCK_FIELD_SIGNATURE = "signature"

# ----- 流式 / 非流式超时（长任务贯通 P0-B） -----
#: 流式连接的 connect：略宽于 DAB→model-hub 的 8s，形成 5<8<10 级联，使最内层
#: 先失败。
STREAM_CONNECT_TIMEOUT_SEC = 10.0
#: 流式 read：相邻两帧之间允许的最大空闲，作为“看门狗”。DAB 在静默期每 15s 注入
#: 一个 ping 帧（真实字节）持续重置该计时器，故正常长思考永不误断；只有连 ping 都
#: 收不到（DAB/上游真卡死）时才在该阈值中止。必须远大于 DAB 的 15s 心跳间隔。
STREAM_READ_TIMEOUT_SEC = 60.0
#: 时钟跳变（睡眠唤醒、沙箱暂停恢复）后的宽限：宿主通知后这么久一行都没收到的流就当作已死，
#: 提前按读超时重试（`stall_watch`）。必须大于 DAB 的 15s ping 间隔，正常的长思考不会被误断。
CLOCK_GAP_GRACE_SEC = 20.0
#: 非流式 connect / read。非流式仅作为“首帧前起流失败”的兜底（见 model.py），
#: read 对整段响应计时且**没有 ping 喂活**，必须覆盖 model-hub→上游的 15 分钟
#: silent-think 预算（timeout_ms=900000），否则兜底路径会先于上游超时截断。
NON_STREAM_CONNECT_TIMEOUT_SEC = 10.0
NON_STREAM_READ_TIMEOUT_SEC = 900.0

# ----- 限流等待提示（Retry-After） -----
#: HTTP 响应头（httpx 头部大小写不敏感）。值为秒数或 HTTP-date（RFC 9110 §10.2.3）。
RETRY_AFTER_HEADER = "retry-after"
#: 错误信封 / SSE error 帧里以秒计的等待提示（DAB 配额契约用 `retry_after`）。
RETRY_AFTER_SECONDS_FIELDS = ("retry_after", "retryAfter")
#: 以毫秒计的等待提示（插件目录授权等设计用 `retry_after_ms`）。
RETRY_AFTER_MS_FIELDS = ("retry_after_ms", "retryAfterMs")
MILLISECONDS_PER_SECOND = 1000.0

__all__ = [
    "PARAM_THINKING",
    "PARAM_REASONING_EFFORT",
    "THINKING_ENABLED",
    "THINKING_DISABLED",
    "STOP_REASON_MAX_TOKENS",
    "TRUNCATION_STOP_REASONS",
    "MAX_TOKENS_STOP_FIELD",
    "MAX_TOKENS_STOP_DONE",
    "RESPONSE_META_STOP_REASON",
    "GENERATE_FINISH_REASON_FIELD",
    "CONTENT_BLOCK_THINKING",
    "CONTENT_BLOCK_THINKING_DELTA",
    "CONTENT_BLOCK_REDACTED_THINKING",
    "CONTENT_BLOCK_TEXT",
    "CONTENT_BLOCK_TEXT_DELTA",
    "THINKING_CONTENT_BLOCK_TYPES",
    "BLOCK_FIELD_TYPE",
    "BLOCK_FIELD_THINKING",
    "BLOCK_FIELD_TEXT",
    "BLOCK_FIELD_DATA",
    "BLOCK_FIELD_SIGNATURE",
    "STREAM_CONNECT_TIMEOUT_SEC",
    "STREAM_READ_TIMEOUT_SEC",
    "CLOCK_GAP_GRACE_SEC",
    "NON_STREAM_CONNECT_TIMEOUT_SEC",
    "NON_STREAM_READ_TIMEOUT_SEC",
    "RETRY_AFTER_HEADER",
    "RETRY_AFTER_SECONDS_FIELDS",
    "RETRY_AFTER_MS_FIELDS",
    "MILLISECONDS_PER_SECOND",
]
