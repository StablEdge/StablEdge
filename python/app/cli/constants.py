"""本地 CLI（sidecar 侧）的常量：网关路由、超时、缓存与 ``<cli_index>`` 的长度预算。

取值与宿主 ``src-tauri/src/cli/`` 对齐的项在注释里标明出处。
"""

from __future__ import annotations

# ---- 安全网关路由（sidecar → 宿主，只接受 sidecar 网关令牌；宿主 routes/cli.rs::ROUTE_INDEX） ----
ROUTE_CLI_INDEX = "/secure/cli/index"

# ---- 超时与缓存 ----
#: 宿主路由自身的超时是 4 秒（routes/cli.rs::INDEX_TIMEOUT）；这里略长，让宿主先回超时错误。
CLI_INDEX_TIMEOUT_SECONDS = 5.0
#: 同一轮里多次取索引不重复打宿主；登记表变化后最迟这么久生效。
CLI_INDEX_CACHE_TTL_SECONDS = 30.0
#: 索引缓存按对话分桶；超过这么多对话时整体清空。
CLI_INDEX_CACHE_MAX_THREADS = 256
#: 宿主地址端口为 0 表示没有宿主（单测、未注入端口），网关直接视为不可用，不发请求。
GATEWAY_DISABLED_PORT = 0

# ---- 宿主返回体字段（gateway_types.rs::IndexResponse / IndexTool，snake_case） ----
INDEX_TOOLS_KEY = "tools"
TOOL_NAME_KEY = "name"
TOOL_SUMMARY_KEY = "summary"
TOOL_SECRET_ENV_NAMES_KEY = "secret_env_names"
TOOL_INVOCATION_KEY = "invocation"
#: 登记的绝对路径（仅本机路径条目；npx 与没有路径的条目不带）：按名字调用不通时的后备写法。
TOOL_PATH_KEY = "path"
#: npx 条目的 invocation 前缀（宿主 constants.rs::NPX_COMMAND + NPX_YES_FLAG）。
NPX_INVOCATION_PREFIX = "npx --yes "

# ---- <cli_index> 长度预算 ----
#: 单条的字符上限（含用途与 invocation），超出截断。
CLI_INDEX_LINE_MAX_CHARS = 200
#: 合计上限，与 MCP 索引（MCP_INDEX_MAX_CHARS）同为约 1,000 tokens。
CLI_INDEX_MAX_CHARS = 2000
CLI_INDEX_ELLIPSIS = "…"

# ---- tool_search 里的 CLI 检索（W4b，app/cli/search.py） ----
#: 一次 tool_search 最多追加几条 CLI 条目。
CLI_SEARCH_MAX_RESULTS = 5
#: 关键词命中名字 / 用途 / 调用写法时各自的权重。
CLI_SEARCH_NAME_WEIGHT = 3
CLI_SEARCH_SUMMARY_WEIGHT = 1
CLI_SEARCH_INVOCATION_WEIGHT = 1
#: ``select:cli:<名>`` 按名字精确取（与内置工具的 ``select:`` 同一前缀，再加 ``cli:``）。
CLI_SELECT_PREFIX = "select:"
CLI_NAME_PREFIX = "cli:"
#: 检索结果条目的 kind（MCP 条目是 ``mcp``、内置是 ``builtin``）。
CLI_ENTRY_KIND = "cli"

# ---- 提示词里引用的工具名（与 app.tools 下的定义一致；本包不 import 工具模块） ----
TERMINAL_TOOL_NAME = "terminal"
SECRET_ENV_TOOL_NAME = "secret_env"
