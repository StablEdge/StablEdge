"""Me：在 sidecar 里拉起 ``stabledge_mh`` 组件，并给私有管道提供 ``me.*`` 方法（对齐稿 v0.1 §8.1.2、§9.2）。

- :meth:`MeCoreHost.start` 打开并初始化组件，成功后装到 ``core.client``（推理路径从那里取）；返回的
  StartReport 由管道层放进 ``ready`` 握手，宿主据此给出 ``me_core_status``。
- ``me.core.reinit`` → :meth:`MeCoreHost.reinit`：只重新初始化组件，不重启 sidecar。
- ``me.config.request`` → :meth:`MeCoreHost.config_request`：宿主已按白名单校验过路径，这里原样转给组件，
  业务上的 4xx/5xx 放在回包 ``status`` 里，不当管道错误。
- 上游流量一律经构造时传入的 transport（桌面的 ``UpstreamTransport``，鉴权由宿主代填，明文不进 sidecar）。

组件包在 sidecar 启动后才 import（重依赖懒加载），包不在时 ``start`` 回 ``ME_CORE_PACKAGE_MISSING``。
:func:`register_pipe` 把上面两个方法和 ``start`` 登记到管道（``app.ipc.pipe``）。
sidecar 入口在 Me 构建里、``PipeServer`` 构造前调 :func:`boot_from_env`：读宿主给的 me-core 目录，
构造 ``MeCoreHost(transport=UpstreamTransport())`` 并登记。
``me.audio.transcribe`` 等 MH 的语音识别那一轮再接。
"""

from __future__ import annotations

import importlib
import logging
import os
from collections.abc import Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any, Final

import httpx

from app.ipc.pipe import CallContext, PipeError, Registry, spec
from app.ipc.pipe.registry import DEFAULT_REGISTRY
from app.ipc.pipe.upstream import UpstreamTransport

from . import client as core_client
from .mh_client import MhClient, mapped_errors

MH_PACKAGE: Final = "stabledge_mh"
#: 管道 ready 握手里组件报告的名字（`components.me_core`），与宿主 `me_core::lifecycle` 一致。
COMPONENT_NAME: Final = "me_core"
#: 管道方法名，与宿主 `me_core::channel` 的常量一致（协议常量 codegen 落地后改为引用生成物）。
METHOD_CONFIG_REQUEST: Final = "me.config.request"
METHOD_CORE_REINIT: Final = "me.core.reinit"
#: 宿主 spawn sidecar 时给的 ``<user_root>/me-core`` 绝对路径（真源 Rust ``sidecar_pipe_session::env::ME_CORE_DIR``）。
ENV_ME_CORE_DIR: Final = spec.ENV_ME_CORE_DIR
#: 组件配置文件名，与宿主 ``storage::ME_CORE_CONFIG_FILE`` 一致。
CONFIG_FILE_NAME: Final = "config.yaml"
#: sidecar 没收到 me-core 目录（宿主没传或不是绝对路径）。
CODE_DIR_MISSING: Final = "ME_CORE_DIR_MISSING"
#: 管道方法登记的超时（秒），与宿主 `config_proxy::CONFIG_TIMEOUT`、`lifecycle::REINIT_TIMEOUT` 一致；
#: 宿主的 deadline 只能缩短它。
CONFIG_REQUEST_TIMEOUT_S: Final = 60.0
CORE_REINIT_TIMEOUT_S: Final = 60.0
#: 组件包没有随 sidecar 打进来（或 import 失败）。
CODE_PACKAGE_MISSING: Final = "ME_CORE_PACKAGE_MISSING"
#: 组件抛了非 ``CoreError`` 的异常，或给回的 StartReport 形状不对。
CODE_START_FAILED: Final = "ME_CORE_START_FAILED"
#: 组件给回的配置回包形状不对。
CODE_BAD_CONFIG_REPLY: Final = "ME_CORE_BAD_REPLY"

_REPORT_OK: Final = "ok"
_REPORT_VERSION: Final = "version"
_REPORT_CODE: Final = "code"
_REPORT_MESSAGE: Final = "message"
_CONFIG_PARAM_METHOD: Final = "method"
_CONFIG_PARAM_PATH: Final = "path"
_CONFIG_PARAM_BODY: Final = "body"
_CONFIG_PARAM_QUERY: Final = "query"
_CONFIG_PARAM_LOCALE: Final = "locale"
_REPLY_STATUS: Final = "status"
_REPLY_BODY: Final = "body"

logger = logging.getLogger(__name__)


def _load_package() -> Any:
    return importlib.import_module(MH_PACKAGE)


def failed_report(code: str, message: str) -> dict[str, Any]:
    return {_REPORT_OK: False, _REPORT_CODE: code, _REPORT_MESSAGE: message}


def report_dict(report: Any) -> dict[str, Any]:
    """组件的 StartReport → 握手用的 ``{ok, version}`` / ``{ok:false, code, message}``。"""

    def field(name: str) -> Any:
        return report.get(name) if isinstance(report, Mapping) else getattr(report, name, None)

    ok = field(_REPORT_OK)
    if ok is True and isinstance(field(_REPORT_VERSION), str):
        return {_REPORT_OK: True, _REPORT_VERSION: field(_REPORT_VERSION)}
    code, message = field(_REPORT_CODE), field(_REPORT_MESSAGE)
    if ok is False and isinstance(code, str) and code:
        return failed_report(code, message if isinstance(message, str) else "")
    return failed_report(CODE_START_FAILED, "model core returned an unexpected start report")


def _error_report(exc: Exception) -> dict[str, Any]:
    code = getattr(exc, "code", None)
    if isinstance(code, str) and code:
        return failed_report(code, str(getattr(exc, "message", "") or exc))
    return failed_report(CODE_START_FAILED, f"{type(exc).__name__}: {exc}")


def config_reply(response: Any) -> dict[str, Any]:
    """组件的 ConfigResponse（``status`` + 正文；对象、映射或二元组都认）→ 管道回包 ``{status, body}``。"""
    if isinstance(response, tuple) and len(response) == 2:
        status, body = response
    elif isinstance(response, Mapping):
        status, body = response.get(_REPLY_STATUS), response.get(_REPLY_BODY)
    else:
        status, body = getattr(response, _REPLY_STATUS, None), getattr(response, _REPLY_BODY, None)
    if not isinstance(status, int) or isinstance(status, bool):
        raise core_client.CoreError(CODE_BAD_CONFIG_REPLY, "model core returned an unexpected config reply")
    return {_REPLY_STATUS: status, _REPLY_BODY: body}


#: 管道方法表的 handler 签名（桌面 12-10 草案）：``async def h(params, ctx) -> dict``；ctx 这里用不到。
PipeHandler = Callable[[Mapping[str, Any], Any], Awaitable[dict[str, Any]]]


class MeCoreHost:
    """一个 sidecar 进程里的一个组件实例。"""

    def __init__(
        self,
        *,
        config_path: Path,
        data_dir: Path,
        transport: httpx.AsyncBaseTransport,
        loader: Callable[[], Any] = _load_package,
    ) -> None:
        self._config_path = config_path
        self._data_dir = data_dir
        self._transport = transport
        self._loader = loader
        self._core: Any = None
        self._package: Any = None

    async def _open(self) -> Any:
        if self._core is None:
            package = self._package = self._loader()
            # open 只绑定路径和 transport、不做 IO（同步、仅关键字参数）；IO 都在 start 里。
            self._core = package.MeCore.open(
                config_path=self._config_path, data_dir=self._data_dir, transport=self._transport, logger=logger
            )
        return self._core

    async def _initialize(self, first: bool) -> dict[str, Any]:
        try:
            core = await self._open()
            report = report_dict(await (core.start() if first else core.reinit()))
        except ImportError as exc:
            report = failed_report(CODE_PACKAGE_MISSING, str(exc))
        except Exception as exc:  # noqa: BLE001 — 任何初始化失败都要变成握手里的结构化结果
            logger.exception("model core initialization failed")
            report = _error_report(exc)
        if report[_REPORT_OK]:
            # 推理路径拿到的是包过的客户端：组件的 CoreError / CallContext 在那里换成 sidecar 的。
            core_client.install(MhClient(self._core, self._package))
        else:
            core_client.clear()
        return report

    async def start(self) -> dict[str, Any]:
        return await self._initialize(first=True)

    async def reinit(self) -> dict[str, Any]:
        # 打开那一步失败过（还没有组件对象）时，重试从头来。
        return await self._initialize(first=self._core is None)

    async def config_request(self, params: Mapping[str, Any]) -> dict[str, Any]:
        core = self._core
        if core is None:
            raise core_client.not_ready()
        query = params.get(_CONFIG_PARAM_QUERY)
        locale = params.get(_CONFIG_PARAM_LOCALE)
        with mapped_errors(self._package.CoreError):
            response = await core.config_request(
                str(params.get(_CONFIG_PARAM_METHOD) or ""),
                str(params.get(_CONFIG_PARAM_PATH) or ""),
                body=params.get(_CONFIG_PARAM_BODY),
                query=query if isinstance(query, Mapping) else None,
                locale=locale if isinstance(locale, str) else None,
            )
        return config_reply(response)

    def pipe_handlers(self) -> dict[str, PipeHandler]:
        """挂到 sidecar 私有管道方法表的 ``me.*`` 方法；失败抛带 ``.code`` 的 ``CoreError``。"""

        async def config_request(params: Mapping[str, Any], _ctx: Any) -> dict[str, Any]:
            return await self.config_request(params)

        async def reinit(_params: Mapping[str, Any], _ctx: Any) -> dict[str, Any]:
            return await self.reinit()

        return {METHOD_CONFIG_REQUEST: config_request, METHOD_CORE_REINIT: reinit}

    async def aclose(self) -> None:
        core_client.clear()
        core, self._core = self._core, None
        if core is not None:
            await core.aclose()


def _as_pipe_errors(handler: PipeHandler) -> Callable[[Mapping[str, Any], CallContext], Awaitable[dict[str, Any]]]:
    """组件的 ``CoreError`` → ``PipeError``（code、message、detail 原样），否则管道只会回 ``PIPE_INTERNAL``。"""

    async def wrapped(params: Mapping[str, Any], ctx: CallContext) -> dict[str, Any]:
        try:
            return await handler(params, ctx)
        except core_client.CoreError as exc:
            raise PipeError(exc.code, exc.message, exc.detail) from exc

    return wrapped


def register_pipe(host: MeCoreHost, registry: Registry = DEFAULT_REGISTRY) -> None:
    """登记 ``me.*`` 方法和组件 ``start``（管道 ``ready`` 里的 ``components.me_core``）。只在 Me 构建里调。"""
    handlers = host.pipe_handlers()
    registry.register(
        METHOD_CONFIG_REQUEST, _as_pipe_errors(handlers[METHOD_CONFIG_REQUEST]), timeout_s=CONFIG_REQUEST_TIMEOUT_S
    )
    # 重新初始化要跑完：中途取消会把组件留在半开的状态。
    registry.register(
        METHOD_CORE_REINIT,
        _as_pipe_errors(handlers[METHOD_CORE_REINIT]),
        timeout_s=CORE_REINIT_TIMEOUT_S,
        cancellable=False,
    )
    registry.register_component(COMPONENT_NAME, host.start)


def boot_from_env(environ: Mapping[str, str] | None = None, registry: Registry = DEFAULT_REGISTRY) -> MeCoreHost | None:
    """sidecar 入口的 Me 钩子：读 ``STABLEDGE_ME_CORE_DIR``，构造组件并登记到管道。

    不做 IO、不 import 组件包（都在 ``start`` 里）。目录没给时仍登记组件，让 ``ready`` 里报
    ``ME_CORE_DIR_MISSING``（宿主显示为失败），而不是缺组件。
    """
    raw = (os.environ if environ is None else environ).get(ENV_ME_CORE_DIR, "")
    data_dir = Path(raw) if raw else None
    if data_dir is None or not data_dir.is_absolute():
        logger.error("%s is missing or not absolute: %r", ENV_ME_CORE_DIR, raw)

        async def missing() -> dict[str, Any]:
            return failed_report(CODE_DIR_MISSING, f"{ENV_ME_CORE_DIR} is missing or not absolute")

        registry.register_component(COMPONENT_NAME, missing)
        return None
    host = MeCoreHost(config_path=data_dir / CONFIG_FILE_NAME, data_dir=data_dir, transport=UpstreamTransport())
    register_pipe(host, registry)
    return host
