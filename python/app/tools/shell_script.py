"""terminal.execute 的 ``script_path``：执行已写好的脚本文件，而不是把整段脚本塞进 command。

长脚本放进 command 时，模型要在工具调用 JSON 里再做一层引号、反斜杠和换行转义，
出错就是整轮作废；脚本内容也会在参数里原样占一份上下文。改为先用 text_file 写文件、
再按路径执行后，参数里只有一个路径。借鉴自 dsh-ops 的 ``ops_bash.script_path``。

路径经安全网关解析成绝对路径（与 text_file 的相对路径同一套规则），再按扩展名选解释器。
只支持本机执行：SSH 成员的命令在远端跑，本机路径在那里无意义。
"""

from __future__ import annotations

import os
import shlex
from pathlib import PurePath

from app.security_proxy import RustSecurityProxy
from app.tools.tool_effects import EFFECT_NONE, command_effect_error

#: 扩展名 → 解释器。PowerShell 脚本受执行策略约束，Windows 客户端默认不允许运行，故不收。
SCRIPT_INTERPRETERS: dict[str, str] = {
    ".py": "python",
    ".js": "node",
    ".mjs": "node",
    ".cjs": "node",
    ".sh": "bash",
}
SCRIPT_COMMAND_LABEL = "[script] {command}"

_DECISION_DENY = "deny"
_WINDOWS = "nt"


def _quote(path: str) -> str:
    # Windows 路径不能含双引号，双引号在 PowerShell 与 CMD 下都按一个参数传递。
    return f'"{path}"' if os.name == _WINDOWS else shlex.quote(path)


def _unsupported(script_path: str) -> str:
    supported = "、".join(SCRIPT_INTERPRETERS)
    return command_effect_error(
        EFFECT_NONE,
        f"script_path 不支持 {script_path!r} 的扩展名，可用 {supported}；其它脚本请写在 command 里。",
    )


async def script_command(proxy: RustSecurityProxy, script_path: str, thread_id: str | None) -> tuple[str, str]:
    """返回 ``(command, "")``；不能执行时返回 ``("", 错误回执)``。"""
    interpreter = SCRIPT_INTERPRETERS.get(PurePath(script_path).suffix.lower())
    if interpreter is None:
        return "", _unsupported(script_path)
    try:
        result = await proxy.path_classify(script_path, thread_id=thread_id)
    except Exception as e:
        return "", command_effect_error(EFFECT_NONE, f"无法解析 script_path {script_path!r}：{e}")
    if result.get("decision") == _DECISION_DENY:
        return "", command_effect_error(EFFECT_NONE, f"Access denied for script_path: {script_path}")
    resolved = str(result.get("resolved_path") or script_path)
    return f"{interpreter} {_quote(resolved)}", ""
