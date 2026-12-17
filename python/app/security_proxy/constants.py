"""Security Gateway 调用的超时等常量。"""

from __future__ import annotations

from typing import Final

#: 读缓存边界：Host 侧不拿会话写锁，正常为毫秒级；读不到时本轮按无边界继续，等久了只是拖慢首包。
CACHE_BOUNDARY_READ_TIMEOUT_SECONDS: Final[float] = 5.0
#: 提交缓存边界：Host 不再排会话写队，只做一次 SQLite IMMEDIATE 写事务（等写锁受 busy_timeout 与重试约束），
#: 上限沿用原有 15s；超时后本轮降级为未持久化。
CACHE_BOUNDARY_COMMIT_TIMEOUT_SECONDS: Final[float] = 15.0
