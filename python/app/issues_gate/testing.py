"""测试用的假宿主批量判定（``/secure/issue/exec-gates``）：替换 :func:`app.issues_gate.batch._post_batch`。

生产代码不引用这里。逐条判定的假宿主各测试文件自己写（回包形状简单）；批量回包要把每一项都包进
``results``，列表层的测试共用这一份。
"""

from __future__ import annotations

from typing import Any

from app.issues_gate.constants import FIELD_ALLOWED
from app.issues_gate.transport_constants import FIELD_RESULTS


class BatchGate:
    """记录每次批量询问，按 ``reply`` 回包。

    - ``reply`` 是异常：抛出；
    - ``reply`` 是单项回包（带 ``allowed`` 的 dict）：每一项都回它；
    - ``reply`` 是 ``{action: 单项回包}``：按项回，没列出的项不回（测回包缺项）；
    - 其他（不认识的回包）：原样返回整个 ``reply``。
    """

    def __init__(self, reply: object, *, per_action: bool = False) -> None:
        self.reply = reply
        self.per_action = per_action
        self.calls: list[tuple[str, tuple[str, ...]]] = []

    async def __call__(self, thread_id: str, actions: list[str]) -> Any:
        self.calls.append((thread_id, tuple(actions)))
        reply = self.reply
        if isinstance(reply, BaseException):
            raise reply
        if self.per_action and isinstance(reply, dict):
            return {FIELD_RESULTS: {a: reply[a] for a in actions if a in reply}}
        if isinstance(reply, dict) and FIELD_ALLOWED in reply:
            return {FIELD_RESULTS: dict.fromkeys(actions, reply)}
        return reply
