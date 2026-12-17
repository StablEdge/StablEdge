"""P4-1 sidecar scope guard。

**契约**（`docs/工程化落地标准.md §5.1`）：sidecar 启动后，**任何**消费用户
路径 / identity / Host 配置路径的业务函数都必须先调用 `require_scope(*fields)`。
Host 在 `Ready` 之前一定会经 `POST /api/v1/settings/scope` 把路径 + identity
推到 sidecar；`kb_db_path` 不在 payload 里，由 `push_scope` 从
`knowledge_base_path` 推导。只要本 guard 返回，调用方
就能安全消费 `app.config.<field>`，不需要在业务点再发明空值 fallback。

未收 scope 时统一抛 `ScopeNotPushedError`，错误码 `SCOPE_NOT_PUSHED`。HTTP
路由层应捕获并返回标准 envelope `{"success": false, "error": "..."}`，
客户端理论上把它当成"瞬态、可重试"——但当前 sidecar envelope 不带
`code` / `retryable` 字段（见 `app/api/_envelope.py` 注释 §6 治理外置），
所以错误码暂时只在异常 message 与 logger 里固定字面量出现，方便 P5 引
入结构化错误时按字面量批量替换。

**为什么不直接读 `app.config.<field>` 在调用点写 if 判断**：
1. 读路径的 fallback 行为不一致——KB 工具会"返回字符串"，browser 工具会
   "抛异常"，registry 又会"静默返回空"——业务侧检查到的"未收 scope"语义
   完全分裂。
2. P11 引入 tenant 切换 / 撤销时，"未收 scope"的判定要扩展（例如旧
   `tenant_id` 已撤销），分散写法会爆炸。
3. 单点也方便测试：`test_scope_guard.py` 直接覆盖本模块即可。

LangChain `@tool` 装饰的 async 函数捕获本异常时把 message 当字符串返回，
这是 LangChain Tool API 的现状（异常会被 LangChain 包装成 ToolException）；
路由层（FastAPI）则用 `try/except` 转 envelope error。
"""

from __future__ import annotations

from collections.abc import Iterable

from app.config import config

# 错误码字面量——供 P5 / P11 替换为结构化错误时全仓搜索定位。
SCOPE_NOT_PUSHED = "SCOPE_NOT_PUSHED"

# 允许校验的字段白名单：只能是 Host 经 `/api/v1/settings/scope` 下发（或由其
# 推导）、且业务消费点确实依赖的字段。显式枚举
# 防止"`require_scope("password")`" 这种笔误把无关字段绑进 guard。
#
# **`kb_db_path` 的特殊性**：与 path scope 字段不同，它不在 scope payload 里，
# 而是 `push_scope` 从 `knowledge_base_path` 推导。把它放进同一张白名单是因为业务侧（HTTP `/api/v1/kb/*` 路由
# 与未来可能的 KB 工具）面对它的"未配置"语义与 path scope 完全一致：
# 空串视为"用户尚未完成配置/Host 未推送默认值"，必须拒绝服务，避免
# `KnowledgeStore("")` 落到 sidecar 进程当前工作目录。
#
# **`department_id` 的特殊性**：identity 形状预留三字段（tenant_id /
# user_id / department_id），白名单与形状一致；当前 sidecar 不依赖它做
# 权限决策（避免误进 P11），但保留在白名单允许业务函数显式声明依赖。
_ALLOWED_FIELDS: frozenset[str] = frozenset(
    {
        "user_root",
        "conversations_dir",
        "skills_dir",
        "cache_dir",
        "knowledge_base_path",
        "kb_db_path",
        "tenant_id",
        "user_id",
        "department_id",
        "workspace_root",
    }
)


class ScopeNotPushedError(RuntimeError):
    """Host 还没经 `/api/v1/settings/scope` 推送的字段被业务消费。

    把 `code` / `missing` 暴露在异常对象上，方便路由层结构化转 envelope，
    也便于单元测试做 `pytest.raises(...)` 后断言具体缺失字段。
    """

    def __init__(self, missing: list[str]) -> None:
        self.code = SCOPE_NOT_PUSHED
        self.missing = list(missing)
        joined = ", ".join(missing)
        super().__init__(f"{SCOPE_NOT_PUSHED}: scope fields not yet pushed by host: [{joined}]")


def require_scope(*fields: str) -> None:
    """断言 *fields* 全部已由 Host 下发；缺失即抛 `ScopeNotPushedError`。

    Args:
        fields: 必须存在且非空的字段名（来自 `_ALLOWED_FIELDS`）。

    Raises:
        ValueError: 字段不在白名单（开发期错误，应在编码时暴露）。
        ScopeNotPushedError: 任一字段未被 Host 推送或值为空串。
    """
    if not fields:
        return

    invalid = [f for f in fields if f not in _ALLOWED_FIELDS]
    if invalid:
        raise ValueError(f"require_scope: invalid field(s) {invalid}; allowed = {sorted(_ALLOWED_FIELDS)}")

    missing: list[str] = []
    for f in fields:
        val = getattr(config, f, "")
        if not val:
            missing.append(f)

    if missing:
        raise ScopeNotPushedError(missing)


def has_scope(*fields: str) -> bool:
    """非阻塞版本：返回 *fields* 是否全部已下发。

    用于"找不到就降级，但不抛异常"的少数路径（例如某些只读 admin 端点
    读不到 scope 时返回 200 + 空集合而不是 503）。业务主路径**必须**
    用 [`require_scope`]，由路由层负责统一转 envelope error。
    """
    try:
        require_scope(*fields)
    except ScopeNotPushedError:
        return False
    return True


def reset_for_test(_fields: Iterable[str] | None = None) -> None:
    """`pytest` 专用：把当前测试用例期间被设置的 scope 字段清空，避免污染
    后续用例。`_fields` 不指定时清所有白名单字段。
    """
    targets = list(_fields) if _fields is not None else list(_ALLOWED_FIELDS)
    for f in targets:
        if f in _ALLOWED_FIELDS and hasattr(config, f):
            setattr(config, f, "")
