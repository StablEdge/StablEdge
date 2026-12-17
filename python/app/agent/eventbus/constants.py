"""事件总线常量（单一真源；阶段2 对齐稿 §3、§4、§5）。

自定义事件名不在这里，统一在 ``eventbus/names.py``。
"""

from __future__ import annotations

from typing import Final

from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID

# ---------------------------------------------------------------------------
# schema 标识（纯 JSON，为迁 Rust 预留；改形状必须升版本号）
# ---------------------------------------------------------------------------
SCHEMA_BUS_EVENT: Final = "se.bus_event/1"
SCHEMA_RUN_CONTEXT: Final = "se.run_context/1"

# ---------------------------------------------------------------------------
# BusEvent.kind：图事件 5 种与 runtime/events.py 的 KIND_* 同值，另加模型 3、工具 3、custom 1
# ---------------------------------------------------------------------------
KIND_MODEL_START: Final = "model_start"
KIND_MODEL_DELTA: Final = "model_delta"
KIND_MODEL_END: Final = "model_end"
#: 模型调用抛异常：只给录制 / 调试用，消费端不出帧（同 astream_events v2 没有模型错误事件）。
KIND_MODEL_ERROR: Final = "model_error"
KIND_TOOL_START: Final = "tool_start"
KIND_TOOL_END: Final = "tool_end"
KIND_TOOL_ERROR: Final = "tool_error"
KIND_CUSTOM: Final = "custom"

# ---------------------------------------------------------------------------
# Scope.kind
# ---------------------------------------------------------------------------
SCOPE_GRAPH: Final = "graph"
SCOPE_NODE: Final = "node"
SCOPE_MODEL: Final = "model"
SCOPE_TOOL: Final = "tool"
SCOPE_SUBAGENT: Final = "subagent"
SCOPE_TEAM_MEMBER: Final = "team_member"
#: 隐藏调用（后台压缩摘要等）：块内模型事件带 ``data.hidden``，主流不出帧（取代 run tags）。
SCOPE_HIDDEN: Final = "hidden"
#: 子树事件由所属 worker 改名转发的 scope（主流据此判定「子代理事件」，取代 parent_ids）。
WORKER_SCOPE_KINDS: Final = frozenset({SCOPE_SUBAGENT, SCOPE_TEAM_MEMBER})

# ---------------------------------------------------------------------------
# BusEvent.data 的键
# ---------------------------------------------------------------------------
#: model_start：逻辑模型 id。
DATA_MODEL: Final = "model"
#: model_delta：一个消息分片（``AIMessageChunk`` 形状，to_json 时编码为 se.msg/1）。
DATA_CHUNK: Final = "chunk"
#: model_end：合并后的完整消息。
DATA_MESSAGE: Final = "message"
#: model_*：后台压缩摘要等「隐藏 run」，消费端不出帧（取代 tags 里的 COMPACT_SUMMARY_RUN_TAG）。
DATA_HIDDEN: Final = "hidden"
#: model_*：写到输出上限后的续写调用（P-040c），消费端跳过 start、正文接在前文后（取代 LLM_CONTINUATION_RUN_TAG）。
DATA_CONTINUATION: Final = "continuation"
#: tool_*：工具入参（JSON 值）。
DATA_INPUT: Final = "input"
#: tool_end：工具返回值。
DATA_OUTPUT: Final = "output"
#: tool_error / model_error：异常的类型名与说明文本（工具层传入 ``describe_tool_error`` 的结果）。
DATA_ERROR_MESSAGE: Final = "message"
DATA_ERROR_TYPE: Final = "error_type"
#: tool_*：本次调用的 metadata（tool_call_id、wire call、deferred 等），取代 LC 事件的 ``metadata``。
DATA_METADATA: Final = "metadata"
#: ``BusEvent.merged_metadata()`` 补的键（LC 下工具内事件的 metadata 继承了它）。
META_TOOL_CALL_ID: Final = "tool_call_id"

# ---------------------------------------------------------------------------
# 模型消息 id：LC 1.7 给流式分片补的 ``lc_run--<run_id>``；后台压缩切点按它反查迭代号（对齐稿 F4）
# ---------------------------------------------------------------------------
MODEL_MESSAGE_ID_PREFIX: Final = "lc_run--"
#: LC 在流末补的空分片的 ``chunk_position``。
CHUNK_POSITION_LAST: Final = "last"

# ---------------------------------------------------------------------------
# 子代理 / Team 成员 run 的身份键：写在 run 的 metadata（RunContext.request）里，键名沿用现值，
# 子代理 state 里同名字段与之同值。parent_thread_id 的真源在 runtime/run_config.py。
# ---------------------------------------------------------------------------
META_WORKER_ID: Final = "subagent_worker_id"
META_SUBAGENT_INSTANCE_ID: Final = "subagent_instance_id"
META_SUBAGENT_CAPABILITY: Final = "subagent_capability"
META_SUBAGENT_NAME: Final = "subagent_name"
META_SUBAGENT_LABEL: Final = "subagent_label"
#: 报告归属的 worker：续跑的一轮写回实例第一轮那份报告。
META_SUBAGENT_REPORT_ID: Final = "subagent_report_id"
#: 确认卡 / 审批卡透传的子代理身份字段（安全确认、MCP、安装、Office 四种卡共用，顺序即写入顺序）。
SUBAGENT_CARD_KEYS: Final = (
    META_WORKER_ID,
    META_SUBAGENT_INSTANCE_ID,
    META_SUBAGENT_LABEL,
    META_SUBAGENT_CAPABILITY,
    META_SUBAGENT_NAME,
    METADATA_PARENT_THREAD_ID,
)

# ---------------------------------------------------------------------------
# 总线
# ---------------------------------------------------------------------------
#: 每条总线的 seq 从 1 开始。
SEQ_START: Final = 1
#: 图事件的名字：根图用 graph_id，START 步不出节点事件名。
NODE_NONE: Final = ""
STEP_NONE: Final = 0
