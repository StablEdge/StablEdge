"""Cache boundary 读写降级、epoch 单调与决策日志用到的常量。"""

from __future__ import annotations

from typing import Final

#: 进程内记录「提交降级、Host 未必落库」的对话数上限；超出时丢最早的，丢了只是少一次追赶机会。
UNPERSISTED_LINEAGE_MAX_THREADS: Final[int] = 256
#: Host 严格 CAS（不带 catch_up）允许 final 相对 expected 前进的最大格数（Rust ``validate_request``）。
#: 降级后追赶时落差在此以内仍走严格 CAS，超过才带 ``catch_up``；它不是拒绝追赶的上限。
HOST_STRICT_CAS_MAX_STEP: Final[int] = 1
#: 追赶提交日志里的来源：同一轮降级后的下一次提交直接追赶 / 普通提交 409 后凭账本追赶。
CATCH_UP_PATH_AFTER_DEGRADE: Final[str] = "after_degrade"
CATCH_UP_PATH_LEDGER: Final[str] = "ledger"

#: 进程内「已发给 DAB 的最大 epoch」账本的会话数上限；超出时丢最久未用的，丢了退回 Host 与 DAB 兜底。
EPOCH_LEDGER_MAX_NAMESPACES: Final[int] = 1024
#: 一次节点调用里收到前缀冲突 409 后最多换 epoch 重发几次。带 next_free_epoch 时一次就够，
#: 第二次留给「刚拿到的空位又被别的请求占走」的竞争。
MAX_CACHE_CONFLICT_REBASES: Final[int] = 2
#: Host 读回的 epoch 小于这个值即视为没读到（读失败时 `read_stored_epoch` 返回 0）。
MIN_VALID_EPOCH: Final[int] = 1

#: 缓存边界预持久化既没法降级、也没法补救时 error 帧的 code（与前端 ``LOCAL_ERROR_CODE`` 同值）。
#: 只剩 Host 判请求无效（4xx 非 409）或回执对不上这两种；409 与超时 / 5xx 都已降级继续本轮。
CODE_CACHE_BOUNDARY_PERSIST_FAILED: Final[str] = "CACHE_BOUNDARY_PERSIST_FAILED"
#: 对应的 message：不带 Host 响应体（里面可能有网关信封原文）。
DETAIL_CACHE_BOUNDARY_PERSIST_FAILED: Final[str] = "缓存边界没能写入本机宿主，本轮已停止；可以直接重试。"
#: 回执对不上时没有 HTTP 状态码，error 帧的 status 记 0（与 ``structured_error_payload`` 的缺省一致）。
CACHE_BOUNDARY_PERSIST_NO_STATUS: Final[int] = 0
#: Host 统一错误体 ``{success, error}`` 里错误对象的字段名。
HOST_ERROR_FIELD: Final[str] = "error"
#: Host 提交 409 时错误对象里带的已存 epoch（与 CAS 裁决同一事务读到）；旧 Host 不带，这时再读一次 Host。
HOST_CONFLICT_STORED_EPOCH_FIELD: Final[str] = "stored_epoch"

#: 每次 decide 一条的结构化日志：事件名与字段名。只放 hash 与数字，不放正文、账号或 token。
BOUNDARY_LOG_EVENT: Final[str] = "cache_boundary_decision"
BOUNDARY_LOG_CONVERSATION: Final[str] = "conversation_hash"
BOUNDARY_LOG_REASONS: Final[str] = "reasons"
BOUNDARY_LOG_PREVIOUS_EPOCH: Final[str] = "previous_epoch"
BOUNDARY_LOG_CURRENT_EPOCH: Final[str] = "current_epoch"
BOUNDARY_LOG_PREVIOUS_SYSTEM: Final[str] = "previous_system_fp"
BOUNDARY_LOG_CURRENT_SYSTEM: Final[str] = "current_system_fp"
BOUNDARY_LOG_PREVIOUS_TOOLS: Final[str] = "previous_tools_fp"
BOUNDARY_LOG_CURRENT_TOOLS: Final[str] = "current_tools_fp"
BOUNDARY_LOG_PREVIOUS_STRUCTURE: Final[str] = "previous_structure_fp"
BOUNDARY_LOG_CURRENT_STRUCTURE: Final[str] = "current_structure_fp"
BOUNDARY_LOG_LEGACY: Final[str] = "legacy_structure_branch"
BOUNDARY_LOG_STATE_MISSING: Final[str] = "state_missing"
#: epoch 前进一格时的 debug 日志事件名：带原因码、会话 ID 与前后 epoch，不带正文。
BOUNDARY_LOG_EPOCH_BUMP_EVENT: Final[str] = "cache_boundary_epoch_bump"
#: 指纹形如 ``sha256:<64 hex>``，日志只留前缀之后的这么多位，够跨仓比对又不刷屏。
BOUNDARY_LOG_FINGERPRINT_CHARS: Final[int] = 12
#: 指纹的算法前缀，截断时去掉。
FINGERPRINT_PREFIX: Final[str] = "sha256:"
