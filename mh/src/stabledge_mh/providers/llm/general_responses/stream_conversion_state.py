"""Responses SSE → Messages 风格事件转换中跨事件累积的状态。

独立成文件是为了避免 ``stream_event_converter`` → ``stream_lifecycle_handlers`` /
``stream_delta_handlers`` / ``stream_event_helpers`` 引用 ``StreamConversionState``
时回到 ``stream_event_converter`` 形成循环 import。

adapter 在迭代 SSE 时持有该状态对象，并把它一直透传给各 handler。
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(slots=True)
class StreamConversionState:
    """跨事件累积的状态（adapter 在迭代 SSE 时持有，本模块独占维护）。"""

    output_index_to_block_index: dict[int, int] = field(default_factory=dict)
    item_id_to_block_index: dict[str, int] = field(default_factory=dict)
    next_block_index: int = 0
    # Blocks that already received a delta. Upstreams may skip deltas (e.g.
    # parallel function calls) and only send the full payload on ``*.done``.
    blocks_with_delta: set[int] = field(default_factory=set)
    has_function_call: bool = False
    started: bool = False
