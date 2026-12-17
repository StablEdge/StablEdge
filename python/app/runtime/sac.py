"""Windows 智能应用控制（Smart App Control，SAC）：宿主传来的状态，以及识别命令输出里的拦截特征。

SAC 开着时，没有可信签名的 ``.pyd`` / ``.dll`` / ``.node`` 加载会被拦，用户机器上现装的扩展模块都在此列。
宿主读注册表后经 :data:`SAC_STATE_ENV` 传进来（``src-tauri/src/sac/mod.rs``）；老宿主不传时按不适用处理。

SAC 一旦关掉，不重装 Windows 就打不开，所以给模型的说明里明确不许引导用户关掉它。
错误码登记见 ``docs/error-codes.md`` §61，宿主常量 ``src-tauri/src/sac/codes.rs``。
"""

from __future__ import annotations

import os
import re

#: 与宿主 ``SAC_STATE_ENV`` 一致。
SAC_STATE_ENV = "STABLEDGE_SAC_STATE"

#: 与宿主 ``SacState::as_str`` 一致。
SAC_STATE_OFF = "off"
SAC_STATE_ON = "on"
SAC_STATE_EVALUATION = "evaluation"
SAC_STATE_UNKNOWN = "unknown"
SAC_STATE_NOT_APPLICABLE = "not_applicable"
SAC_STATES = frozenset({SAC_STATE_OFF, SAC_STATE_ON, SAC_STATE_EVALUATION, SAC_STATE_UNKNOWN, SAC_STATE_NOT_APPLICABLE})

#: 现装的扩展模块加载被 SAC 拦下。
SAC_MODULE_BLOCKED = "SAC_MODULE_BLOCKED"

#: 拦截时系统给出的原文（英文系统）；Python 的 ``DLL load failed`` 与 Node 的 ``ERR_DLOPEN_FAILED`` 都会带上它。
_POLICY_BLOCKED_MARKER = "application control policy has blocked this file"
#: ``ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION``：本地化系统上消息是译文，错误号不变。
SAC_BLOCK_WINERROR = 4551
_WINERROR = re.compile(rf"\[WinError {SAC_BLOCK_WINERROR}\]|\bwinerror[\s=:]+{SAC_BLOCK_WINERROR}\b", re.IGNORECASE)
#: 扩展模块加载失败的通用特征（消息正文随系统语言变化）。SAC 开着时出现它，基本就是被拦了。
_LOAD_FAILURE_MARKERS = ("dll load failed", "err_dlopen_failed")

#: 追加在命令输出后、给模型看的说明；模型据此用用户的语言转告。
SAC_BLOCKED_NOTICE = (
    f"Error: {SAC_MODULE_BLOCKED}: Windows Smart App Control blocked an extension module (.pyd/.dll/.node) "
    "that was installed on this machine at runtime, so it cannot be loaded. Use the packages that ship with the app "
    "instead, or tell the user that the system's Smart App Control blocks newly installed extension modules. "
    "Never suggest turning Smart App Control off: once it is off, it cannot be turned back on without reinstalling Windows."
)


def sac_state() -> str:
    """宿主传来的状态；没传（老宿主、非宿主拉起）为不适用，认不出的值为未知。"""
    raw = os.environ.get(SAC_STATE_ENV, "").strip().lower()
    if not raw:
        return SAC_STATE_NOT_APPLICABLE
    return raw if raw in SAC_STATES else SAC_STATE_UNKNOWN


def sac_blocks_new_modules() -> bool:
    """现装的扩展模块会不会被拦；评估模式暂不拦截。"""
    return sac_state() == SAC_STATE_ON


def is_sac_block(text: str) -> bool:
    """命令输出里有没有 SAC 拦截加载的特征。"""
    lower = text.lower()
    if _POLICY_BLOCKED_MARKER in lower or _WINERROR.search(text):
        return True
    return sac_blocks_new_modules() and any(marker in lower for marker in _LOAD_FAILURE_MARKERS)


def with_sac_notice(text: str) -> str:
    """输出里有拦截特征时在末尾追加 :data:`SAC_BLOCKED_NOTICE`；已经带过就不重复。"""
    if SAC_BLOCKED_NOTICE in text or not is_sac_block(text):
        return text
    return f"{text}\n{SAC_BLOCKED_NOTICE}"
