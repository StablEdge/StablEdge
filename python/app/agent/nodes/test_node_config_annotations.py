"""锁死 LangGraph 节点 `config` 注解的写法。

背景：2026-06-16 修过一次同类问题（见
`docs/archive/review-logs/2026-06/2026-06-16-浏览器截图与RunnableConfig警告修复.md`），当时的做法是
把 `agent_node.py` / `harness.py` / `critic.py` 顶部的 postponed annotations 去掉。
后来新增的 `plugin_guard.py` 同时带上了 `from __future__ import annotations` 和
PEP 604 的 `RunnableConfig | None`，又把同一个坑踩了一遍。

坑的形状：启用 postponed annotations 后运行时注解是字符串，而 LangGraph 的白名单
只收 `'RunnableConfig'` 和 `'Optional[RunnableConfig]'` 两种字符串，不认
`'RunnableConfig | None'`。不匹配时它只发一条 UserWarning，然后**静默跳过 config
注入**——节点照跑，config 恒为 None，事件派发之类依赖 config 的能力无声失效。

因此这里定一条比 LangGraph 更严的房规：凡是首参为 `state` 的节点函数，`config`
注解只能写 `RunnableConfig` 或 `Optional[RunnableConfig]`，与该模块是否启用
postponed annotations 无关。
"""

from __future__ import annotations

import ast
from pathlib import Path

ACCEPTED_CONFIG_ANNOTATIONS = frozenset({"RunnableConfig", "Optional[RunnableConfig]"})
_NODES_DIR = Path(__file__).parent


def _node_functions(tree: ast.AST):
    """产出首参名为 `state` 的函数——这就是 LangGraph 节点的形状。

    `dispatch_harness_event(name, payload, config)` 这类事件派发辅助函数不是节点，
    config 由调用方显式透传，不受本规则约束。以下划线开头的私有 helper 同理：
    即使首参恰好名为 `state`，也不是交给 LangGraph 注册和注入的节点。
    """
    for node in ast.walk(tree):
        if not isinstance(node, ast.AsyncFunctionDef | ast.FunctionDef):
            continue
        if node.name.startswith("_"):
            continue
        args = node.args.args
        if not args or args[0].arg != "state":
            continue
        yield node


def test_graph_node_config_annotations_are_injectable() -> None:
    offenders: list[str] = []
    for path in sorted(_NODES_DIR.glob("*.py")):
        if path.name.startswith("test_"):
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for function in _node_functions(tree):
            for arg in function.args.args:
                if arg.arg != "config" or arg.annotation is None:
                    continue
                annotation = ast.unparse(arg.annotation)
                if annotation not in ACCEPTED_CONFIG_ANNOTATIONS:
                    offenders.append(f"{path.name}:{function.lineno} {function.name} -> {annotation}")

    assert not offenders, (
        "以下节点的 config 注解不在白名单内，LangGraph 可能静默不注入 config："
        + "\n".join(offenders)
        + f"\n只能写：{sorted(ACCEPTED_CONFIG_ANNOTATIONS)}"
    )
