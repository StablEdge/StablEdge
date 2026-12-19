"""Linux 上沙箱不可用时给模型看的固定话：两条路共用的两句，加插件 Worker 那条路自己的一段。

两条路：Skill 脚本（`skill_script_platform_hints.py`，按原因码各说一句）和插件 Worker（这里的
`worker_sandbox_unavailable_hint`，宿主那边不带原因码，只有一段固定的话）。「到哪一页看」和「修复不归你做」
两句只写在这里，两条路说的是同一句。

Worker 那条路上宿主回的码是 `SANDBOX_UNAVAILABLE`（`src-tauri/src/security/sandbox/error.rs` 的
`SandboxError::Unavailable`）。它原样传到这里的只有全局 Worker 这条路（`plugin_worker` 工具走的就是它）；
`plugin/manager.rs` 给声明了 `knowledge_provider` 的插件起进程的那条路把失败统一换成了
`PLUGIN_RUNTIME_FAILED`，到不了这里。只接这一个码：
`SANDBOX_SETUP_FAILED`、`SANDBOX_SPAWN_FAILED` 是当次没起来，不一定是这台电脑缺能力，不接。
别的平台上同一个码什么都不加。
"""

from __future__ import annotations

LINUX_PLATFORM_PREFIX = "linux"

#: 指到设置里的沙箱状态页：那一页按这台电脑的实际情况给原因和修复步骤。
#: 页面名字和前端导航一致（`nav.page.advanced.sandboxStatus`），那边改名这里跟着改。
SEE_STATUS_PAGE = (
    "这台电脑上的具体原因和修复办法，请让用户到「设置 › 高级与诊断 › 沙箱状态」查看"
    "（英文界面是 Settings › Advanced and diagnostics › Sandbox status）。"
)
#: 修复不归模型做。
FIX_IS_NOT_YOURS = (
    "以上修复要由用户本人或系统管理员在系统里完成；你不要自己用终端或 shell 工具安装软件包、修改系统设置。"
)

WORKER_SANDBOX_UNAVAILABLE_CODE = "SANDBOX_UNAVAILABLE"
_WORKER_NOT_STARTED = (
    "这台电脑上的沙箱当前不可用，插件的 Worker 没有启动。这是这台电脑的环境问题，不是这个插件坏了，原样重试无效。"
)
#: 宿主不记「不可用」的结论，每次启动 Worker 都重新探测（`linux_probe.rs`），所以一般不用重启；
#: 个别原因（应用和沙箱程序版本对不上）要重启，那一页上会写。
_WORKER_CALL_AGAIN = "修好以后再调用即可，一般不用重启应用；沙箱状态页上另有说明的，按页面上的做。"
#: 接在 Worker 错误摘要后面的整段话。在摘要外面接，不过摘要那一道高熵串脱敏；之后只过凭据脱敏
#: （`agent/services/plugin_redaction.py`），句子里不要出现「token、key、密码之类的词后面跟半角冒号或等号」的写法。
WORKER_SANDBOX_UNAVAILABLE_HINT = _WORKER_NOT_STARTED + SEE_STATUS_PAGE + FIX_IS_NOT_YOURS + _WORKER_CALL_AGAIN


def worker_sandbox_unavailable_hint(platform: str, code: str) -> str:
    """Worker 调用失败时接在错误摘要后面的话；不适用时返回空串，调用方的输出和原来一字不差。

    `platform` 同 `sys.platform`，`code` 是错误摘要里的码。只在 Linux、码是「沙箱不可用」时有返回。
    """
    if platform.startswith(LINUX_PLATFORM_PREFIX) and code == WORKER_SANDBOX_UNAVAILABLE_CODE:
        return WORKER_SANDBOX_UNAVAILABLE_HINT
    return ""
