"""子代理 run 的子图配置与缓存身份（从 ``delegate_run`` 拆出，控制其体积）。"""

from __future__ import annotations

import hashlib
from typing import TYPE_CHECKING, Any

from app.agent.eventbus.constants import (
    META_SUBAGENT_CAPABILITY,
    META_SUBAGENT_INSTANCE_ID,
    META_SUBAGENT_NAME,
    META_SUBAGENT_REPORT_ID,
    META_WORKER_ID,
)
from app.agent.runtime.constants import (
    CONFIG_KEY_CONFIGURABLE,
    CONFIG_KEY_METADATA,
    CONFIG_KEY_RECURSION_LIMIT,
    CONFIGURABLE_THREAD_ID,
)
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.tools import delegate_constants as dc
from app.tools.delegate_contracts import SUBAGENT_THREAD_PREFIX, subagent_recursion_limit

if TYPE_CHECKING:
    from app.tools.delegate_run import SubagentRun


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[: dc.SUBAGENT_NAMESPACE_DIGEST_CHARS]


def child_worker_id(run: SubagentRun) -> str:
    """子代理模型请求的缓存身份：复用实例时按实例，否则按本次 worker；模型与项目规则变了就换一个。"""
    reuses_instance = run.uses_instance and not run.fork_run
    identity = run.instance_id if reuses_instance else run.worker_id
    # 续跑的一轮接着同一实例的历史往下写：按实例第一轮的 worker 记，前缀才命中缓存。
    if not reuses_instance and run.report_id and not run.fork_run:
        identity = run.report_id
    worker = f"{identity}:model:{digest(run.sub_model)}"
    if run.project_fingerprint:
        worker = f"{worker}:rules:{digest(run.project_fingerprint)}"
    return worker


def graph_config(run: SubagentRun, conversation_namespace: str) -> dict[str, Any]:
    max_iterations: int = run.meta.get("max_iterations", 0)
    return {
        CONFIG_KEY_CONFIGURABLE: {CONFIGURABLE_THREAD_ID: f"{SUBAGENT_THREAD_PREFIX}{conversation_namespace}"},
        CONFIG_KEY_RECURSION_LIMIT: subagent_recursion_limit(max_iterations),
        CONFIG_KEY_METADATA: {
            META_WORKER_ID: run.worker_id,
            # 报告按实例第一轮的 worker 记：追问的答复追加到同一份报告（方案 §2.5）。
            META_SUBAGENT_REPORT_ID: run.report_key,
            META_SUBAGENT_INSTANCE_ID: run.instance_thread_id,
            META_SUBAGENT_CAPABILITY: run.spec.capability,
            META_SUBAGENT_NAME: run.name,
            METADATA_PARENT_THREAD_ID: run.parent_thread_id,
            **(run.fork_run.child_metadata() if run.fork_run else {}),
        },
    }
