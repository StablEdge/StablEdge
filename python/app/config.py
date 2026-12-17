import os
import threading
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_PUBLIC_AGENT_HOSTS = {"stabledge.com", "www.stabledge.com"}

#: 所有配置字段对应环境变量的前缀。
AGENT_ENV_PREFIX = "AGENT_"
#: sidecar 监听地址的环境变量名；宿主 `src-tauri/src/sidecar/listen_host.rs` 的 `HOST_ENV` 须一致。
HOST_ENV = f"{AGENT_ENV_PREFIX}HOST"
#: sidecar 默认监听地址（宿主 spawn 时也显式写这个值）。
DEFAULT_HOST = "127.0.0.1"
#: sidecar 只允许监听这些回环地址；其他值让配置构造失败（fail closed）。
#: 不含 `::1`。管道第四笔起 sidecar 不再监听端口，`host`/`port` 只剩校验，随后续清理一起删。
LOOPBACK_HOSTS = (DEFAULT_HOST, "localhost")


class AppConfig(BaseSettings):
    host: str = DEFAULT_HOST
    port: int = 0

    rust_security_url: str = "http://127.0.0.1:0"
    sidecar_shutdown_token: str = ""
    plugin_broker_token: str = ""

    # **P4-1**：路径与 identity 全部由 Host (`/api/v1/settings/scope`) 在 Ready
    # 之前下发；sidecar 不再保留启动期路径默认兜底（旧版曾硬编默认值，
    # P4-A 已移除；见 `docs/工程化落地标准.md §5.1`）。业务消费点必须用
    # `app.scope_guard.require_scope(...)` 防御未收到 scope 的窗口。
    knowledge_base_path: str = ""

    # 后端源站、桌面 JWT 与设备标识**不在**这里：它们随每次请求的凭据租约下发
    # （见 `app.credentials`）。曾经的全局副本没有有效期与代号概念，是"流到一半
    # 偶发 401"和"新 token 打到旧源站"的根源。

    # Paths pushed from Rust via /api/v1/settings/scope
    user_root: str = ""
    conversations_dir: str = ""
    skills_dir: str = ""
    cache_dir: str = ""
    workspace_root: str = ""
    prompt_overrides: list[dict[str, object]] = Field(default_factory=list)

    # **P4-1 形状预留**：identity 与路径共同来自 Host，P11 启动后
    # `tenant_id` / `user_id` 才会带真实 JWT claim。当前阶段：
    # - sidecar 接收并写入字段，但**不**做权限决策（避免误进入 P11）；
    # - 业务消费点通过 `app.scope_guard.require_scope("tenant_id", ...)`
    #   显式声明依赖；
    # - 字段缺失视为"未收 scope"，与路径未下发同等对待。
    tenant_id: str = ""
    user_id: str = ""
    department_id: str = ""

    # Knowledge base settings
    kb_embedding_model: str = ""
    # LanceDB 目录。由 `knowledge_base_path` 推导（见 `derive_kb_db_path`），
    # 推导点在 `settings_routes.push_scope`。
    kb_db_path: str = ""
    # 分块参数。0 / 负值由 `app.kb.chunker` 解释为"不分块"。默认值与 `chunker`
    # 里的常量保持一致，改动请同时改两处（一致性由 `test_chunker.py` 锁住）。
    kb_chunk_tokens: int = 512
    kb_chunk_overlap_tokens: int = 64

    # NOTE: per-request thread context 已迁出到 `app.runtime.context.current_thread_id`
    # （ContextVar），消除原 `current_thread_id` 全局可变属性在多并发请求下互相覆盖的隐患。

    max_iterations: int = 0  # 0 = unlimited

    # Agent 执行安全确认总开关。True（默认）时，代码修改、skill 使用、
    # Python/Node/NPM/Git 等代码执行类 shell 命令会在执行前走对话内确认卡；
    # False 时直接执行。注意：这不是全局对话超时设置。
    agent_safety_confirmation_enabled: bool = True
    # 单次人工审批等待时间。上限必须给 rule proposal 的 Host TTL
    # 留出至少 60 秒用于签发并消费 receipt。
    approval_timeout_seconds: int = Field(default=120, ge=60, le=360)
    # 不限时的确认 / 询问卡片类别（取值见 card_timeouts.CARD_TIMEOUT_CATEGORIES）。
    # 不在列表里的类别按 approval_timeout_seconds（询问卡按其固定秒数）超时。
    untimed_card_categories: list[str] = Field(default_factory=list)

    # Harness（Agent Complex 档）进程级保底开关（docs/mode/Agent-Harness架构设计.md §5）。
    # True（默认）：请求带 harness=true 且非 chat 模式时进入 harness 编排；
    # False：强制全部回落 Lite（现行 ReAct），出问题一键回退。
    # 生效判定单一来源是 mode_policy.resolve_harness（本开关以参数注入）。
    harness_enabled: bool = True
    # 以下 3 个是运维/排障用的保底开关，刻意只走 AGENT_* 环境变量、不进设置页
    # 与 general_settings_store：普通用户关掉会静默丢失 Hook / 续跑能力。
    # Hook Runtime 与 Skill Runtime 独立；关闭时不恢复旧 learning_review 旁路。
    hook_runtime_enabled: bool = True
    # Builtin self-improvement companion Hook 的独立启用开关，不跟随 Skill enabled。
    self_improvement_hook_enabled: bool = True
    # 跨请求中断续跑灰度闸。关闭时拒绝 resume，不静默回落 Lite。
    harness_resume_enabled: bool = True

    # Agent Lite 细粒度 Todo 指南。关闭时仅注入稳定的基础使用提示；开启后
    # 追加原子化拆分、测试/验证/交付覆盖与复杂度路由规则。
    lite_granular_todos_enabled: bool = False

    # 单个对话的子代理并发上限（每轮派发与后台同时在跑共用）；合法范围与默认值见
    # app.tools.delegate_limits（1 到 6），设置页可调。沙箱池大小另算。
    subagent_max_concurrency: int = 6
    # 非 git 项目影子仓库的补充排除规则（gitignore 语法，整表替换）；见 app.tools.delegate_limits。
    subagent_shadow_excludes: list[str] = Field(default_factory=list)

    # 当前 DAB 会校验 conversation_id + cache_epoch 的历史前缀一致性；默认
    # 开启。仅在对接不支持该协议的旧 DAB 时显式设为 false。
    llm_cache_metadata_enabled: bool = True
    # Claude prompt cache 的统一 TTL；设置页仅允许这两个 DAB 合法值。
    prompt_cache_ttl: Literal["5m", "1h"] = "1h"

    model_config = SettingsConfigDict(
        env_prefix=AGENT_ENV_PREFIX,
    )

    @field_validator("host")
    @classmethod
    def _host_must_be_loopback(cls, value: str) -> str:
        """sidecar 只听回环：用户环境里的 `AGENT_HOST=0.0.0.0` 不能把它暴露到局域网。"""
        if value not in LOOPBACK_HOSTS:
            allowed = "、".join(LOOPBACK_HOSTS)
            raise ValueError(
                f"环境变量 {HOST_ENV} 的值 {value!r} 无效：sidecar 只允许监听回环地址"
                f"（{allowed}）。请删除该环境变量或改成回环地址后重启。"
            )
        return value


def derive_desktop_agent_api_base(agent_backend_url: str) -> str:
    """把 DAB 源站推导成 API base 路径。

    正式环境的流量经 nginx 打 `/api/v1/desktop`，由它重写到服务真实的
    `/api/v1/desktop-agent` 前缀；开发期直连服务必须用真实前缀。

    只接受调用方传入的源站——DAB 源站唯一的合法来源是当次请求的凭据租约。曾经
    这里可以回落到全局 config，那条回落让"新 token 打到旧源站"成为可达状态。
    """
    base = (agent_backend_url or "").rstrip("/")
    if not base:
        return ""
    host = (urlparse(base).hostname or "").lower()
    prefix = "/api/v1/desktop" if host in _PUBLIC_AGENT_HOSTS else "/api/v1/desktop-agent"
    return f"{base}{prefix}"


config = AppConfig()

#: 宿主 spawn 时经环境注入的内部令牌字段（关机 / 内部令牌、插件 broker 令牌）。
#: 11-23 sidecar 加固 D：`config` 读进内存后由 `scrub_secret_env` 从环境删掉。
SECRET_TOKEN_FIELDS = ("sidecar_shutdown_token", "plugin_broker_token")


def secret_token_env_names() -> tuple[str, ...]:
    """上面字段对应的环境变量名，按 `env_prefix` 推导，不另写一份字面量。"""
    prefix = str(AppConfig.model_config.get("env_prefix", ""))
    return tuple(f"{prefix}{name}".upper() for name in SECRET_TOKEN_FIELDS)


def scrub_secret_env() -> None:
    """令牌已读进 `config` 后从本进程环境删掉，之后起的子进程（代码节点、MCP、技能脚本）都继承不到。"""
    for name in secret_token_env_names():
        os.environ.pop(name, None)


#: LanceDB 目录相对 `knowledge_base_path` 的固定子目录名。
KB_DB_DIR_NAME = ".lancedb"


def derive_kb_db_path(knowledge_base_path: str) -> str:
    """把 `knowledge_base_path` 推导成 LanceDB 目录（`architecture.md` 约定）。

    空串（Host 未配置 KB 目录）**原样返回空串**而不是拼出 `.lancedb`——否则
    会得到一个相对路径，让 `KnowledgeStore` 落到 sidecar 进程当前工作目录，
    正是 `scope_guard` 要挡住的那类静默错路径。
    """
    trimmed = (knowledge_base_path or "").strip()
    if not trimmed:
        return ""
    return str(Path(trimmed) / KB_DB_DIR_NAME)


class ModelAssignments:
    """Thread-safe runtime model assignments (not persisted across restarts)."""

    def __init__(self) -> None:
        self._data: dict[str, str] = {}
        # 槽位 → 思考强度档位 id。按槽位记而不是按模型记：两个槽选同一模型也能各用各的档位。
        self._efforts: dict[str, str] = {}
        self._lock = threading.Lock()

    def get_snapshot(self) -> dict[str, str]:
        with self._lock:
            return dict(self._data)

    def set(self, key: str, value: str) -> None:
        with self._lock:
            self._data[key] = value

    def remove(self, key: str) -> str | None:
        """Remove one assignment (and its effort) without raising when the slot is absent."""
        with self._lock:
            self._efforts.pop(key, None)
            return self._data.pop(key, None)

    def set_effort(self, key: str, effort: str | None) -> None:
        """设置或清除（``None`` / 空串）某个槽位的思考强度档位。"""
        with self._lock:
            if effort:
                self._efforts[key] = effort
            else:
                self._efforts.pop(key, None)

    def efforts(self) -> dict[str, str]:
        """已配置模型的槽位上设置的档位（槽位没配模型时档位不生效，也不返回）。"""
        with self._lock:
            return {key: value for key, value in self._efforts.items() if key in self._data}

    def clear(self) -> None:
        """Remove all assignments under the same lock used by reads and writes."""
        with self._lock:
            self._data.clear()
            self._efforts.clear()

    def to_dict(self) -> dict[str, str]:
        with self._lock:
            return dict(self._data)

    def __contains__(self, key: str) -> bool:
        with self._lock:
            return key in self._data


model_assignments = ModelAssignments()
