"""QQ passive-reply budget: how long, and how many times, one inbound message may be answered.

QQ only lets a bot speak freely inside a *passive reply*: a send that names the inbound
``msg_id`` it answers. Each inbound message opens a window, and each window has a count:

* C2C (1:1): 60 minutes, 4 replies;
* group @: 5 minutes, 5 replies;
* guild channel @: 5 minutes, no published count.

Past either limit the platform rejects the send with an opaque error, and the person on the
other side simply never hears back. So the budget is checked **before** sending and an
exhausted one is reported with a generic code the Host turns into a desktop notice — never a
silent drop. The tracker lives in memory: after a restart the count restarts at zero, which can
only over-estimate what is left, and the platform's own refusal still catches that case.
"""

from collections import OrderedDict
from dataclasses import dataclass

from connector_app.providers.qq_api import ERROR_REPLY_QUOTA_EXHAUSTED, ERROR_REPLY_WINDOW_EXPIRED

PEER_C2C = "c2c"
PEER_GROUP = "group"
PEER_CHANNEL = "channel"

C2C_WINDOW_S = 60 * 60
C2C_QUOTA = 4
GROUP_WINDOW_S = 5 * 60
GROUP_QUOTA = 5
CHANNEL_WINDOW_S = 5 * 60
#: Stop this long before the window closes: a send that leaves at 4:59 lands after 5:00.
WINDOW_SAFETY_S = 10
#: Inbound messages remembered; older ones fall back to "unknown, assume fresh count".
MAX_TRACKED_MESSAGES = 512
MS_PER_S = 1000


@dataclass(frozen=True)
class ReplyRule:
    window_s: int
    #: ``None`` = the platform publishes no per-message cap.
    quota: int | None


RULES: dict[str, ReplyRule] = {
    PEER_C2C: ReplyRule(C2C_WINDOW_S, C2C_QUOTA),
    PEER_GROUP: ReplyRule(GROUP_WINDOW_S, GROUP_QUOTA),
    PEER_CHANNEL: ReplyRule(CHANNEL_WINDOW_S, None),
}


@dataclass
class _Usage:
    used: int = 0
    #: ``msg_seq`` must be unique per ``msg_id`` even across failed attempts.
    next_seq: int = 1


class ReplyBudget:
    def __init__(self) -> None:
        self._usage: OrderedDict[str, _Usage] = OrderedDict()

    def _entry(self, message_id: str) -> _Usage:
        usage = self._usage.get(message_id)
        if usage is None:
            usage = _Usage()
            self._usage[message_id] = usage
            while len(self._usage) > MAX_TRACKED_MESSAGES:
                self._usage.popitem(last=False)
        else:
            self._usage.move_to_end(message_id)
        return usage

    def remaining(self, kind: str, message_id: str) -> int | None:
        """Replies left for this message; ``None`` = uncapped."""
        rule = RULES[kind]
        if rule.quota is None:
            return None
        usage = self._usage.get(message_id)
        return rule.quota - (usage.used if usage else 0)

    def check(self, kind: str, message_id: str, received_at_ms: int, now_ms: int) -> str | None:
        """The error code that forbids one more reply, or ``None`` when it may go out."""
        rule = RULES[kind]
        if received_at_ms and now_ms - received_at_ms > (rule.window_s - WINDOW_SAFETY_S) * MS_PER_S:
            return ERROR_REPLY_WINDOW_EXPIRED
        left = self.remaining(kind, message_id)
        if left is not None and left <= 0:
            return ERROR_REPLY_QUOTA_EXHAUSTED
        return None

    def next_seq(self, message_id: str) -> int:
        usage = self._entry(message_id)
        seq = usage.next_seq
        usage.next_seq += 1
        return seq

    def consume(self, message_id: str) -> None:
        self._entry(message_id).used += 1
