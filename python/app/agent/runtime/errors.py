"""自研图执行器的异常。

``AgentGraphRecursionError`` 继承 ``RecursionError``：LangGraph 的 ``GraphRecursionError`` 也是它的
子类，按 ``RecursionError`` 捕获的地方两种引擎下都不用改。错误文案与 langgraph 1.2.16
（``pregel/main.py`` + ``errors.create_error_message``）逐字一致：异常文本可能经错误帧到达前端，
差分测试会比对它。
"""

from __future__ import annotations

from typing import Final

_RECURSION_ERROR_CODE: Final = "GRAPH_RECURSION_LIMIT"
_INVALID_RETURN_ERROR_CODE: Final = "INVALID_GRAPH_NODE_RETURN_VALUE"
_TROUBLESHOOTING_URL_PREFIX: Final = "https://docs.langchain.com/oss/python/langgraph/errors/"


def _with_troubleshooting(message: str, error_code: str) -> str:
    return f"{message}\nFor troubleshooting, visit: {_TROUBLESHOOTING_URL_PREFIX}{error_code}"


def recursion_error_message(limit: int) -> str:
    return _with_troubleshooting(
        f"Recursion limit of {limit} reached without hitting a stop condition. "
        "You can increase the limit by setting the `recursion_limit` config key.",
        _RECURSION_ERROR_CODE,
    )


class AgentGraphRecursionError(RecursionError):
    """步数超过 ``recursion_limit``。"""

    def __init__(self, limit: int, *, node: str | None = None) -> None:
        self.limit = limit
        self.node = node
        super().__init__(recursion_error_message(limit))


class AgentGraphUpdateError(ValueError):
    """节点返回值不是 dict，或图的输入为空。文案同 langgraph ``InvalidUpdateError`` / ``EmptyInputError``。"""

    @classmethod
    def invalid_return(cls, value: object) -> AgentGraphUpdateError:
        return cls(_with_troubleshooting(f"Expected dict, got {value}", _INVALID_RETURN_ERROR_CODE))

    @classmethod
    def empty_input(cls, channel: str) -> AgentGraphUpdateError:
        return cls(f"Received no input for {channel}")


class AgentGraphBuildError(ValueError):
    """构图不合法（节点重名或不存在、条件边映射缺键、终点不可达等），或路由返回了映射外的键。"""
