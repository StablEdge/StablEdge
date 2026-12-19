"""这台机器的沙箱后端有没有声明「Skill 脚本不能监听」，以及声明了时加给模型看的那一句。

有没有声明由宿主决定（沙箱后端自己说，``src-tauri/src/security/sandbox/script_limits.rs``），启动 sidecar 时经
环境变量 ``STABLEDGE_SKILL_SCRIPT_NO_LISTEN`` 传进来（``src-tauri/src/sidecar/launch_env.rs``）。sidecar 不自己
判断平台：

- 变量是 ``1``：后端声明了脚本不能监听，``run_script`` 的 ``network_hosts`` 说明后面多一句；
- 变量没有设（单独跑 sidecar、跑测试）、是 ``0`` 或别的值：后端没有这样声明，工具的参数 schema 就是原来那个类，
  给模型的文字和没有这个变量时逐字相同。``0`` 只表示「没声明」，不表示「能监听」。

为什么放在工具说明里：监听被拒时脚本自己拿到一个权限错误然后退出，宿主并不知情，没有地方能在结果里补一句。

这是后端的固定性质，宿主运行中不会改，``app.tools.skill_tool`` 在 import 时读一次。
"""

from __future__ import annotations

import os
from collections.abc import Mapping

from pydantic import BaseModel, Field, create_model

#: 与宿主 ``sidecar::launch_env::ENV_SKILL_SCRIPT_NO_LISTEN`` 同名；改一边要改另一边。
SCRIPT_NO_LISTEN_ENV = "STABLEDGE_SKILL_SCRIPT_NO_LISTEN"
#: 宿主表示「后端声明了脚本不能监听」的取值。
SCRIPT_NO_LISTEN_DECLARED = "1"
#: 要换说明的那个参数。
NETWORK_HOSTS_FIELD = "network_hosts"
#: 接在 ``network_hosts`` 原说明后面的那一句。只说 listen：UDP 绑端口收包不经过它，不能写成「收不到任何连接」。
NO_LISTEN_NOTE = (
    "On this computer scripts cannot listen for incoming connections: listen() on a TCP port or a Unix socket "
    'fails with "Operation not permitted". Do not retry; if a script has to run a server, tell the user it '
    "cannot run here."
)
_NOTE_SEPARATOR = " "


def scripts_cannot_listen(environ: Mapping[str, str] | None = None) -> bool:
    """宿主有没有说脚本不能监听；``environ`` 缺省读进程环境变量。只认一个取值，其余都按没说。"""
    return (os.environ if environ is None else environ).get(SCRIPT_NO_LISTEN_ENV) == SCRIPT_NO_LISTEN_DECLARED


def with_listen_note(model: type[BaseModel], no_listen: bool) -> type[BaseModel]:
    """参数 schema：没声明时就是 ``model`` 本身；声明了时字段名、顺序、校验和其余说明都不变，
    只在 ``network_hosts`` 的说明后面接上 :data:`NO_LISTEN_NOTE`。"""
    if not no_listen:
        return model
    original = model.model_fields[NETWORK_HOSTS_FIELD]
    described = f"{original.description}{_NOTE_SEPARATOR}{NO_LISTEN_NOTE}"
    replaced = (original.annotation, Field(default=original.default, description=described))
    return create_model(model.__name__, __base__=model, **{NETWORK_HOSTS_FIELD: replaced})
