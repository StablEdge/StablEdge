# 必须是第一件事：Linux 上宿主为了让 PyInstaller 解包到本机应用目录改了 `TMPDIR`，这里先恢复成
# 用户原来的值，再 import 别的（见 `connector_app/onefile_tmpdir.py`）。
from connector_app.onefile_tmpdir import restore_tmpdir

restore_tmpdir()

import argparse
import asyncio
import logging
import os
import sys
from contextlib import asynccontextmanager

from app.api import code_worker, team_routes

# 代码节点的子进程（见 `app.api.code_routes`）：打包版只有这一个可执行文件，子进程带此参数
# 重新启动自己。必须在接管 stdio、日志配置与任何重 import 之前分流。
if __name__ == "__main__" and sys.argv[1:2] == [code_worker.CODE_WORKER_FLAG]:
    sys.exit(code_worker.main())

# 出包自检（团队形态，`build.py` 打完调用）：冻结产物里按字符串 import 的团队版路由齐不齐。同样要在接管 stdio 之前。
if __name__ == "__main__" and sys.argv[1:2] == [team_routes.TEAM_SELF_CHECK_FLAG]:
    sys.exit(team_routes.self_check())

# 宿主私有管道（对齐稿 v0.1 §1.1、§4.2）：作为入口运行时第一件事接管 fd 0/1（之后谁 print 都进 stderr），
# 紧接着同步发 `hello`——它代替原来的端口行，必须早于下面的重型 import（S1 启动契约）。
# 以模块身份被 import 时（codegen dump_openapi、测试）跳过。
_PIPE_FDS: tuple[int, int] | None = None
if __name__ == "__main__":
    from app.ipc.pipe import take_over_stdio, write_hello

    _PIPE_FDS = take_over_stdio()
    write_hello(_PIPE_FDS[1])

# 轻量日志 + 启动计时：均不触发 uvicorn / fastapi / langgraph 等重 import。
# startup_timing 在被 import 时即建立计时基线（早于下方重 import），
# 这样 PHASE_PROCESS_START → PHASE_IMPORTS_DONE 的差值即"重 import 耗时"。
# import 顺序按 isort 字母序（logging_redaction 在前），二者皆为轻量模块，
# 对"基线尽早建立"无实质影响。
from app.logging_redaction import install_logging_redaction
from app.startup_timing import (
    PHASE_APP_READY,
    PHASE_HELLO_SENT,
    PHASE_IMPORTS_DONE,
    PHASE_PROCESS_START,
)
from app.startup_timing import (
    mark as mark_startup_phase,
)

install_logging_redaction()

from app.logging_config import configure_sidecar_file_logging

_sidecar_log_path = configure_sidecar_file_logging()

# 文件日志就绪后立即打首个阶段点（基线已在 startup_timing 被 import 时建立）。
mark_startup_phase(PHASE_PROCESS_START)
if _PIPE_FDS is not None:
    mark_startup_phase(PHASE_HELLO_SENT)
if _sidecar_log_path is not None:
    logging.info(
        "sidecar file logging enabled",
        extra={
            "code": "SIDECAR_LOGGING_READY",
            "tier": "info",
            "diagnostic_message": f"path={_sidecar_log_path}",
        },
    )

from app.config import config, scrub_secret_env


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser()
    parser.add_argument("--security-port", type=int, required=False)
    return parser


def _apply_security_port(args: argparse.Namespace) -> None:
    """把宿主下发的 Security Gateway 端口写入 config 与环境变量（sidecar 起的子进程从环境变量读）。"""
    if args.security_port:
        rust_security_url = f"http://127.0.0.1:{args.security_port}"
        config.rust_security_url = rust_security_url
        os.environ["AGENT_RUST_SECURITY_URL"] = rust_security_url


_ARGS: argparse.Namespace | None = None
if _PIPE_FDS is not None:
    _ARGS = _build_arg_parser().parse_args()
    _apply_security_port(_ARGS)

# —— 重量级 import（一律在 hello 之后）——
from fastapi import FastAPI

from app import sidecar_loop_noise, sidecar_pipe_serve, sidecar_shutdown
from app.api import runtime_routes, settings_routes, skill_routes
from app.api.agent.router import router as agent_router
from app.api.auth_middleware import install_http_middleware

# **P10-5b** 启动期一次性 warn：sidecar 在 `STABLEDGE_E2E_FAKE_LLM=1` 下挂载
# 测试通道（详见 `app/api/agent/stream_routes.py::_FAKE_E2E_MODE`）。生产
# 部署任何情况下都不应该看到这条 warn——一旦看到说明运行环境被注入了
# 测试 env，必须立刻停服排查。
if os.environ.get("STABLEDGE_E2E_FAKE_LLM") == "1":
    logging.warning(
        "STABLEDGE_E2E_FAKE_LLM=1: agent stream is in TEST FAKE mode; "
        "do not use in production. /api/v1/agent/stream will bypass LangGraph "
        "and emit deterministic SSE frames for E2E smoke (P10-5b).",
    )

_cleanup_started = False
_cleanup_lock: asyncio.Lock | None = None


async def cleanup_sidecar_resources() -> None:
    """Best-effort cleanup for resources that outlive a single request."""

    global _cleanup_started, _cleanup_lock
    if _cleanup_lock is None:
        _cleanup_lock = asyncio.Lock()

    async with _cleanup_lock:
        if _cleanup_started:
            return
        _cleanup_started = True

        try:
            from app.skills.watcher import stop_watcher

            stop_watcher()
        except Exception as exc:
            logging.warning("sidecar cleanup: stop_watcher failed: %s", exc)

        try:
            from app.agent.context.compact_registry import background_compact_registry

            # 在途的后台摘要任务随 sidecar 退出取消，不留 "Task was destroyed but it is pending"。
            await background_compact_registry.aclose()
        except Exception as exc:
            logging.warning("sidecar cleanup: background compaction cancel failed: %s", exc)

        try:
            from app.security_proxy import close_loopback_client

            await close_loopback_client()
        except Exception as exc:
            logging.warning("sidecar cleanup: security proxy close failed: %s", exc)

        try:
            from app.llm.cloud_http import close_cloud_clients

            await close_cloud_clients()
        except Exception as exc:
            logging.warning("sidecar cleanup: cloud http close failed: %s", exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # 管道会话的 warmup 里跑到这里，之后发 `ready`；与 PHASE_IMPORTS_DONE 的差值即 lifespan 启动耗时。
    mark_startup_phase(PHASE_APP_READY)
    sidecar_loop_noise.install_peer_reset_filter(asyncio.get_running_loop())
    try:
        yield
    finally:
        await sidecar_shutdown.finish_lifespan(cleanup_sidecar_resources())


# 不暴露 /docs、/redoc、/openapi.json；codegen 的 dump_openapi 直接调 `app.openapi()`，不受影响。
app = FastAPI(
    title="Agent Desktop Sidecar",
    version="0.3.0",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
# 只认经宿主私有管道进来的请求，见 app.api.auth_middleware、app.api.transport。
install_http_middleware(app)

# sidecar HTTP 路由契约为 `/api/v1/<domain>/...`；旧前缀 `/api/<domain>` 已于 v0.4.x 下线。
API_PREFIX = "/api/v1"


def _mount_domain(router, *, domain: str, tags: list[str]) -> None:
    app.include_router(router, prefix=f"{API_PREFIX}/{domain}", tags=tags)


_mount_domain(agent_router, domain="agent", tags=["agent"])
try:
    from app.api import kb_routes

    _mount_domain(kb_routes.router, domain="kb", tags=["knowledge-base"])
except ImportError as _kb_import_error:
    # 注意：**缺 lancedb 不会走到这里**。`kb_routes` 已把 lancedb 改成 lazy
    # import（见该模块 docstring），所以缺 KB 后端时路由照常挂载，由
    # `kb_routes._require_kb_backend()` 在请求期返回 `KB_BACKEND_UNAVAILABLE`
    # envelope error。这圈 except 只兜住 `kb_routes` 自身真正的 import 期故障
    # （FastAPI / Pydantic / wire 模型层面），属于开发期错误。
    logging.warning("kb_routes import failed, /api/v1/kb disabled: %s", _kb_import_error)
_mount_domain(skill_routes.router, domain="skills", tags=["skills"])
_mount_domain(settings_routes.router, domain="settings", tags=["settings"])
_mount_domain(runtime_routes.router, domain="runtime", tags=["runtime"])

from app.api import model_failover_routes

_mount_domain(model_failover_routes.router, domain="settings", tags=["settings"])

from app.api import tool_catalog_routes

_mount_domain(tool_catalog_routes.router, domain="tools", tags=["tools"])

from app.api import code_routes

_mount_domain(code_routes.router, domain="code", tags=["code"])

from app.api import diagnostics_routes

_mount_domain(diagnostics_routes.router, domain="diagnostics", tags=["diagnostics"])

from app.api import git_routes

_mount_domain(git_routes.router, domain="git", tags=["git"])

# 团队版专有路由（同事转发摘要等）只在登记点挂载；me 形态不挂、不 import（StablEdge Me D12）。
from app.api.team_routes import mount_team_routes

mount_team_routes(_mount_domain)

# 所有重 import + 路由挂载完成；与 PHASE_PROCESS_START 的差值即"重 import 耗时"。
mark_startup_phase(PHASE_IMPORTS_DONE)


@app.get("/health")
async def health():
    return {"status": "ok"}


# 退出不再走 HTTP：宿主发管道通知 `shutdown` 或关 stdin，见 `app.sidecar_pipe_serve`。

# Me 版内核的 boot 模块（只在 Me 分支上有）；团队版不 import，所以按名字延迟加载。
_ME_CORE_BOOT_MODULE = "app.llm.core.mh_boot"


def _boot_me_core() -> None:
    """Me 形态在管道会话起来前登记内核方法（对齐稿 v0.1 §4.2）。

    `boot_from_env()` 不做 IO、不 import 组件包；它读宿主注入的 `STABLEDGE_ME_CORE_DIR`，
    缺了照样登记、在 ready 里报 `ME_CORE_DIR_MISSING`，不抛异常。返回值不用管。
    """
    from app.flavor import is_me_build

    if is_me_build():
        import importlib

        importlib.import_module(_ME_CORE_BOOT_MODULE).boot_from_env()


def main() -> None:
    if _PIPE_FDS is None:
        sys.exit("sidecar must be started by the host with stdio pipes (run app/main.py as a script)")
    scrub_secret_env()  # 令牌已读进内存，之后起的子进程继承不到
    rpc_in, rpc_out = _PIPE_FDS
    _boot_me_core()
    asyncio.run(sidecar_pipe_serve.serve(app, rpc_in, rpc_out))


if __name__ == "__main__":
    main()
