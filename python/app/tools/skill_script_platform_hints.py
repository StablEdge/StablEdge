"""按平台覆盖 `run_script` 的宿主错误提示；目前只有 Linux 有覆盖项。

Linux 上「沙箱不可用」还能再细一层：本地 Skill 的错误体里宿主可能带一个原因码（`reason`），
`sandbox_unavailable_reason_hint` 把它换成一句原因（说得准的带一句怎么修），再指到设置里的沙箱状态页，
接在原来那句提示后面。没有原因码、或者码不在表里时什么都不加（表外的字不会被回显出去）。表里的码和
宿主那张单子一一对应：`src-tauri/src/security/sandbox/linux_unavailable_reason.rs`，增减要一起改。
同一个码在沙箱状态页上也有一句说明（前端 `agent.sandboxStatus.reason.*`），两边说的要是同一件事。
"""

from __future__ import annotations

from collections.abc import Mapping

# 「到哪一页看」和「修复不归你做」两句和插件 Worker 那条路共用，只写在 `linux_sandbox_guidance.py`，每个原因码后面都接。
from app.tools.linux_sandbox_guidance import FIX_IS_NOT_YOURS as _FIX_IS_NOT_YOURS
from app.tools.linux_sandbox_guidance import LINUX_PLATFORM_PREFIX
from app.tools.linux_sandbox_guidance import SEE_STATUS_PAGE as _SEE_STATUS_PAGE

SANDBOX_UNAVAILABLE_CODE = "SKILL_SCRIPT_SANDBOX_UNAVAILABLE"
GATEWAY_ERROR_REASON_KEY = "reason"

LINUX_GATEWAY_ERROR_HINTS: dict[str, str] = {
    "SKILL_SCRIPT_SANDBOX_UNAVAILABLE": (
        "当前系统上 Skill 脚本沙箱不可用，脚本没有执行。"
        "这是本机环境或当前版本的限制，重试无效。"
        "不要改用终端或 shell 工具运行同一个脚本，那样脚本不受沙箱隔离。"
        "请把这个错误告诉用户。"
    ),
    "SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND": (
        "当前系统上找不到可用的 bash，无法运行 .sh 脚本。重试无效，请把这个错误告诉用户。"
    ),
    "SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS": (
        "Skill 脚本的临时目录落在内存文件系统上（tmpfs、ramfs 或 hugetlbfs），脚本没有执行："
        "脚本写的文件会不受限制地占用内存。"
        "这是本机环境的问题，重试无效，也不要改用终端或 shell 工具运行同一个脚本。"
        "请告诉用户：把应用的本机数据目录放到磁盘上"
        "（启动应用时把 XDG_DATA_HOME 设成磁盘上的目录），然后重启应用。"
    ),
    "SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP": (
        "当前对话的工作区就是应用自己的沙箱临时目录，或在它里面，"
        "脚本没有执行：那里放的是别的脚本调用的临时文件。"
        "重试无效，也不要改用终端或 shell 工具运行同一个脚本。"
        "请告诉用户：换一个不在应用本机数据目录里面的项目文件夹，再在那个项目里新建对话。"
    ),
}


#: 修好以后不用重启应用：宿主不记「不可用」的结论，每次调用都重新探测（`linux_probe.rs`）。
_NO_RESTART_NEEDED = "修好以后再运行脚本即可，不用重启应用。"
#: 自检没过、又说不出具体是哪一项的那几个码共用这一句。
_SELFTEST_UNCLEAR = "沙箱自检没有通过，具体是哪一项不明确。请把这个原因码告诉用户；重新安装本应用的软件包有可能解决。"


#: 原因码 → 一句话。句子里不写路径、不写具体的包管理命令；页面名字不写在句子里，由 `_SEE_STATUS_PAGE` 统一接。
#: `SBX_USERNS_APPARMOR` 只写原因不写修法：修法分五种情况，错误体里不带是哪一种，步骤在沙箱状态页上。
LINUX_SANDBOX_UNAVAILABLE_REASONS: dict[str, str] = {
    "SBX_BWRAP_NOT_FOUND": (
        "系统里没有安装 bubblewrap（沙箱依赖的系统组件）。"
        "用系统的软件包管理器装上 bubblewrap 即可。" + _NO_RESTART_NEEDED
    ),
    "SBX_BWRAP_UNTRUSTED": (
        "系统里的 bubblewrap 不是归 root 所有、别的用户改不了的普通文件，为安全起见不使用它。"
        "请用系统的软件包管理器重新安装 bubblewrap。" + _NO_RESTART_NEEDED
    ),
    "SBX_BWRAP_VERSION_UNKNOWN": (
        "认不出系统里 bubblewrap 的版本。请用系统的软件包管理器重新安装或升级 bubblewrap。" + _NO_RESTART_NEEDED
    ),
    "SBX_USERNS_APPARMOR": (
        "系统的 AppArmor 限制了普通程序创建隔离环境，而本应用的沙箱程序没有被放行。" + _NO_RESTART_NEEDED
    ),
    "SBX_USERNS_DISABLED": (
        "这台电脑禁用了普通用户创建隔离环境（非特权 user namespace）的能力，沙箱建不起来。"
        "需要系统管理员在系统里打开这项能力。" + _NO_RESTART_NEEDED
    ),
    "SBX_LANDLOCK_UNAVAILABLE": (
        "这台电脑的内核不支持或没有启用 Landlock（沙箱依赖的内核功能）。"
        "需要系统管理员启用它，或者换用受支持的系统版本。"
    ),
    "LAUNCHER_MISSING": (
        "本应用的沙箱程序没有装上（安装不完整，或者不是用本应用的软件包安装的）。请重新安装本应用的软件包。"
    ),
    "PROBE_PROTO_TOO_OLD": "本应用的沙箱程序和应用本身的版本对不上。请重启应用；还不行就重新安装本应用的软件包。",
    "SBX_SELFTEST_FAILED": _SELFTEST_UNCLEAR,
    "PROBE_SPAWN_FAILED": _SELFTEST_UNCLEAR,
    "PROBE_WAIT_FAILED": _SELFTEST_UNCLEAR,
    "PROBE_TIMEOUT": _SELFTEST_UNCLEAR,
    "PROBE_REPORT_MISSING": _SELFTEST_UNCLEAR,
    "PROBE_EXIT_MISMATCH": _SELFTEST_UNCLEAR,
}


def platform_gateway_error_hints(platform: str) -> dict[str, str]:
    """返回 `platform`（同 `sys.platform`）的提示覆盖项副本；无覆盖项时返回空字典。"""
    if platform.startswith(LINUX_PLATFORM_PREFIX):
        return dict(LINUX_GATEWAY_ERROR_HINTS)
    return {}


def sandbox_unavailable_reason_hint(platform: str, code: str, body: Mapping[str, object]) -> str:
    """接在「沙箱不可用」提示后面的那句原因；不适用时返回空串，调用方拼出来的提示和原来一字不差。

    `body` 是宿主的错误体。只在 Linux、码是「沙箱不可用」、`reason` 是表里的码时才有返回。
    """
    if not platform.startswith(LINUX_PLATFORM_PREFIX) or code != SANDBOX_UNAVAILABLE_CODE:
        return ""
    reason = body.get(GATEWAY_ERROR_REASON_KEY)
    if not isinstance(reason, str):
        return ""
    sentence = LINUX_SANDBOX_UNAVAILABLE_REASONS.get(reason)
    if sentence is None:
        return ""
    return f"原因（{reason}）：{sentence}{_SEE_STATUS_PAGE}{_FIX_IS_NOT_YOURS}"
