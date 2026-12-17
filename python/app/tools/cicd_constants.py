"""``cicd`` 工具的名字与 action 分组（单一来源；审批、只读归类、并发分组都从这里取）。

宿主侧契约见 ``src-tauri/src/cicd/agent.rs``（``/secure/cicd``），设计见
``docs/ability/云端构建方案.md``「Agent 工具」一节。
"""

from __future__ import annotations

CICD_TOOL_NAME = "cicd"

#: 只读、可并发：项目对齐状态、本地 CI 配置、最近运行、运行详情、日志片段、运行前检查。
CICD_READ_ACTIONS: frozenset[str] = frozenset({"status", "workflows", "runs", "detail", "logs", "preflight"})
#: 改变平台状态或写本机文件，执行前要用户确认（安全确认开关关闭时随之放行）。
CICD_WRITE_ACTIONS: frozenset[str] = frozenset({"run", "rerun", "cancel", "download"})
#: 后台等待一次运行结束（不改任何东西，结果稍后送达）。
CICD_WAIT_ACTION = "wait"
CICD_ACTIONS: frozenset[str] = CICD_READ_ACTIONS | CICD_WRITE_ACTIONS | {CICD_WAIT_ACTION}

#: 宿主路由请求超时（秒）：下载大产物最长一小时，其余是普通平台接口。
CICD_REQUEST_TIMEOUT_SECONDS = 60.0
CICD_DOWNLOAD_TIMEOUT_SECONDS = 3600.0

#: 后台等待：轮询间隔、默认与最大等待时长（秒）、每个对话同时等待的上限。
CICD_WAIT_POLL_SECONDS = 20
CICD_WAIT_DEFAULT_SECONDS = 1800
CICD_WAIT_MAX_SECONDS = 3600
CICD_WAIT_MAX_PER_THREAD = 3
#: 后台登记表里的 job 名。
CICD_JOB_NAME = "cicd"
