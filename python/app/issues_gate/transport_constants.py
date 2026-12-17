"""exec-gate 询问的传输常量（Q-49）：任务库忙的原因码、回包字段、重试次数、退避与总预算。

与宿主 ``src-tauri/src/issues/gate_read.rs`` 对应：宿主一次判定最坏等锁 3.8s（``gate_worst_case``），
小于单次读超时 ``constants.EXEC_GATE_TIMEOUT_SECONDS``（5s，宿主 ``SIDECAR_EXEC_GATE_TIMEOUT`` 同值，两端有
parity 测试）。
"""

from __future__ import annotations

#: 与宿主 ``issues::codes::ISSUE_GATE_STORE_BUSY`` 同值（``docs/error-codes.md`` 登记）：任务库被写事务占着，
#: 宿主短等待 + 退避后仍拿不到读锁。执行封顶时在回包 ``reason`` 里，间接执行守门时就是 ``code``。
ISSUE_GATE_STORE_BUSY = "ISSUE_GATE_STORE_BUSY"

#: 回包里的原因码字段（执行封顶查不清时宿主带上，拒绝码仍是 ``ISSUE_EXEC_CAP_DENIED``）。
FIELD_REASON = "reason"

#: 读超时或任务库忙时的总尝试次数（含首次）：只重试 1 次，连不上不重试。
EXEC_GATE_MAX_ATTEMPTS = 2
#: 重试前的退避：给占库的写事务一点时间收尾。
EXEC_GATE_RETRY_BACKOFF_SECONDS = 0.5
#: 一次判定（含重试）的总耗时上限：首次最长 5s + 退避 0.5s 后，第二次仍剩 4.5s，大于宿主最坏的 3.8s。
EXEC_GATE_TOTAL_BUDGET_SECONDS = 10.0

#: 工具列表的批量判定路由（宿主 ``security/server/routes/exec_gates.rs``）：一次问齐，宿主只开一次库、只拿一次读锁。
EXEC_GATES_ROUTE = "/secure/issue/exec-gates"
#: 批量请求的动作列表字段与回包的逐项结果字段（结果按动作 wire 值索引，每项同逐条回包）。
FIELD_ACTIONS = "actions"
FIELD_RESULTS = "results"

#: 询问失败的两类（任务库忙不算失败：拿到了回包，由调用方按回包判）。
FAILURE_UNREACHABLE = "unreachable"
FAILURE_TIMEOUT = "timeout"
