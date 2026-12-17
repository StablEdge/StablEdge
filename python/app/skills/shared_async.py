"""共享技能注册表的异步入口：扫描放到线程里，不占事件循环。

首次构建要把每个 Skill 目录的文件全部读一遍、算 sha256（``dir_hash``），单个 Skill 可达 5 万个文件、1 GiB。
在事件循环上做，宿主心跳（10 秒一次 ping，连续 3 次没回 pong 判卡死，见 docs/events.md §2.4.1）
会把 sidecar 杀掉；重启后缓存为空，下一次请求又要整读一遍。所以：

- 扫描（``discover_skills_with_diagnostics``）在线程里跑；
- 替换注册表内容（``SkillRegistry.replace_scanned``）和重载回调回到事件循环上做，
  读注册表的协程看不到扫了一半的状态；
- 同一事件循环上的首次构建和重载由一把锁串行，不会重复扫描。

同步入口 ``registry.get_shared_registry()`` 保留：事件循环上的入口（对话流、技能路由）先
``await ensure_shared_registry()``，之后同步读到的都是已建好的单例。sidecar 发 ``ready`` 后还会在后台预先构建一次。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.skills import registry as _registry
from app.skills.registry import SkillRegistry

logger = logging.getLogger(__name__)

# 锁绑在创建它的事件循环上；换了循环（测试里每个用例一个）就换一把。
_lock_owner: tuple[asyncio.AbstractEventLoop, asyncio.Lock] | None = None
# 同步代码排出去的重载任务：留住引用，防止任务被回收。
_pending: set[asyncio.Task[int]] = set()


def _lock() -> asyncio.Lock:
    global _lock_owner
    loop = asyncio.get_running_loop()
    if _lock_owner is None or _lock_owner[0] is not loop:
        _lock_owner = (loop, asyncio.Lock())
    return _lock_owner[1]


def _scan() -> tuple[list[Any], list[Any]]:
    """在线程里跑：扫描技能目录，返回 (skills, diagnostics)。"""
    from app.config import config
    from app.skills.loader import discover_skills_with_diagnostics

    return discover_skills_with_diagnostics(config.skills_dir, metadata_only=True)


def _built() -> SkillRegistry | None:
    # 单例变量归 registry 模块管；本模块是它在事件循环上的入口，只在这里读写。
    return _registry._shared_registry


async def ensure_shared_registry() -> SkillRegistry:
    """单例还没建好就在线程里扫描后装上；已建好直接返回。可直接用作 FastAPI 依赖。"""
    if _built() is None:
        async with _lock():
            if _built() is None:
                skills, diagnostics = await asyncio.to_thread(_scan)
                # 等线程期间同步入口可能已经抢先建好，那就用它的，丢掉这次结果。
                if _built() is None:
                    fresh = SkillRegistry()
                    fresh.replace_scanned(skills, diagnostics)
                    _registry._shared_registry = fresh
    return _registry.get_shared_registry()


async def shared_reload_async() -> int:
    """重新扫描、替换单例内容，再触发重载回调（清编译好的图等）；返回 Skill 数。"""
    async with _lock():
        skills, diagnostics = await asyncio.to_thread(_scan)
        target = _built()
        if target is None:
            target = SkillRegistry()
            _registry._shared_registry = target
        count = target.replace_scanned(skills, diagnostics)
    for callback in _registry._on_reload_callbacks:
        callback()
    return count


def _finish(task: asyncio.Task[int]) -> None:
    _pending.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logger.warning("Background skill registry reload failed", exc_info=task.exception())


def request_shared_reload() -> None:
    """同步代码要求重载：在事件循环线程上就排一个后台任务；不在（已经离开事件循环）就照旧同步重载。"""
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        _registry.shared_reload()
        return
    task = loop.create_task(shared_reload_async())
    _pending.add(task)
    task.add_done_callback(_finish)
