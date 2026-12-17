"""本地 CLI 错误码（前缀 ``LOCAL_CLI_``；与宿主 ``src-tauri/src/cli/codes.rs``、前端 constantsErrors.ts 一致）。

前两个码 sidecar 不产出（只读索引），登记在此便于统一引用与三端对照；``LOCAL_CLI_INSTALL_*`` 由
cli_install（W4b）回给模型。名称 / 环境变量名不合规时宿主走通用的 ``VALIDATION_FAILED``，不另起码。
五处一致（Rust / Python / TS / skills.json / docs）由 ``test_cli_install_codes_parity.py`` 守着。
"""

from __future__ import annotations

#: 登记表里没有这个名字的 CLI。
LOCAL_CLI_NOT_FOUND = "LOCAL_CLI_NOT_FOUND"
#: 检测失败或登记表读写失败（宿主内部问题，可重试）。
LOCAL_CLI_DETECT_FAILED = "LOCAL_CLI_DETECT_FAILED"
#: 安装失败：校验不过、安装器找不到、执行失败或超时、同名 npx 冲突、宿主不可用等。
LOCAL_CLI_INSTALL_FAILED = "LOCAL_CLI_INSTALL_FAILED"
#: 预览票据未知、已用过、过期或不属于本对话。
LOCAL_CLI_INSTALL_TOKEN_EXPIRED = "LOCAL_CLI_INSTALL_TOKEN_EXPIRED"
#: 无人值守运行不允许安装 CLI。
LOCAL_CLI_INSTALL_UNATTENDED_DENIED = "LOCAL_CLI_INSTALL_UNATTENDED_DENIED"
#: 用户在安装审批卡上拒绝（或超时）。
LOCAL_CLI_INSTALL_DENIED = "LOCAL_CLI_INSTALL_DENIED"
#: Q400：外部任务会话不能安装 CLI（宿主 preview / commit 都拒，不弹卡；执行封顶放开也不放行）。
LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED = "LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED"
#: 0.4.7 P3 §3.2：带本人身份的 CLI / 远程 MCP 在外部会话里不可用（宿主 shell / terminal / MCP 网关产出）。
LOCAL_CLI_EXTERNAL_SESSION_DENIED = "LOCAL_CLI_EXTERNAL_SESSION_DENIED"
#: 0.4.7 P3 §3.3：带本人身份 CLI 的禁用子命令（宿主网关与 sidecar 确认门都产出；无人值守的写也用它）。
LOCAL_CLI_SUBCOMMAND_DENIED = "LOCAL_CLI_SUBCOMMAND_DENIED"

#: cli_install 回给模型的码（宿主之外的失败一律折成 ``LOCAL_CLI_INSTALL_FAILED``）。
CLI_INSTALL_ERROR_CODES: frozenset[str] = frozenset(
    {
        LOCAL_CLI_INSTALL_FAILED,
        LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
        LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
        LOCAL_CLI_INSTALL_DENIED,
        LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED,
    }
)


def error_text(code: str, message: str = "") -> str:
    """回给模型的错误文本：``Error: <code>: <message>``。"""
    detail = message.strip()
    return f"Error: {code}: {detail}" if detail else f"Error: {code}"
