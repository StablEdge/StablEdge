"""主题工具的网关路由、超时与工具名（单一来源）。

路由与 ``src-tauri/src/security/server/routes/theme.rs`` 的 ``ROUTE_THEME_*`` 逐字一致。
三个工具都不改用户当前主题：导入、应用、退回只能由用户在宿主弹窗和设置页里点。
"""

from __future__ import annotations

THEME_CURRENT_ROUTE = "/secure/theme/current"
THEME_PACK_ROUTE = "/secure/theme/pack"
THEME_OPEN_PREVIEW_ROUTE = "/secure/theme/open_preview"

THEME_CURRENT_TIMEOUT_SECONDS = 15.0
#: 打包后宿主还要用导入那套校验整包跑一遍（图片重编码、对比度），给足余量。
THEME_PACK_TIMEOUT_SECONDS = 120.0
THEME_OPEN_PREVIEW_TIMEOUT_SECONDS = 10.0

THEME_INSPECT_CURRENT_TOOL_NAME = "theme_inspect_current"
THEME_PACK_TOOL_NAME = "theme_pack"
THEME_OPEN_PREVIEW_TOOL_NAME = "theme_open_preview"
THEME_TOOL_NAMES: frozenset[str] = frozenset(
    {THEME_INSPECT_CURRENT_TOOL_NAME, THEME_PACK_TOOL_NAME, THEME_OPEN_PREVIEW_TOOL_NAME}
)

#: 主题包扩展名；输出路径和预览路径都必须以它结尾（宿主另有同样的校验）。
THEME_PACKAGE_SUFFIX = ".sdt"
