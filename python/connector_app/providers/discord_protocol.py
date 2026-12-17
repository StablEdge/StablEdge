"""Discord Gateway vocabulary: opcodes, intents, close codes and the pure decisions on them."""

import random
from collections.abc import Callable
from enum import Enum

OP_DISPATCH = 0
OP_HEARTBEAT = 1
OP_IDENTIFY = 2
OP_RESUME = 6
OP_RECONNECT = 7
OP_INVALID_SESSION = 9
OP_HELLO = 10
OP_HEARTBEAT_ACK = 11

INTENT_GUILDS = 1 << 0
INTENT_GUILD_MESSAGES = 1 << 9
INTENT_DIRECT_MESSAGES = 1 << 12
#: Privileged: must be switched on in the developer portal, else the gateway closes 4014.
INTENT_MESSAGE_CONTENT = 1 << 15
BASE_INTENTS = INTENT_GUILDS | INTENT_GUILD_MESSAGES | INTENT_DIRECT_MESSAGES
FULL_INTENTS = BASE_INTENTS | INTENT_MESSAGE_CONTENT

GATEWAY_QUERY = "/?v=10&encoding=json"
GATEWAY_BOT_PATH = "/gateway/bot"
EVENT_READY = "READY"
EVENT_RESUMED = "RESUMED"
EVENT_MESSAGE_CREATE = "MESSAGE_CREATE"

CLOSE_AUTH_FAILED = 4004
CLOSE_INVALID_SEQ = 4007
CLOSE_SESSION_TIMED_OUT = 4009
CLOSE_INVALID_SHARD = 4010
CLOSE_SHARDING_REQUIRED = 4011
CLOSE_INVALID_API_VERSION = 4012
CLOSE_INVALID_INTENTS = 4013
CLOSE_DISALLOWED_INTENTS = 4014
#: Our own close code when we drop a connection to resume it. Closing with 1000/1001 would
#: tell Discord the session is over and the resume would be refused.
RESUMABLE_CLOSE_CODE = 4000

#: Reconnect backoff: base · 2^attempt, capped, with full jitter.
BACKOFF_BASE_SECONDS = 1.0
BACKOFF_MAX_SECONDS = 60.0
#: A rejected token does not fix itself; retry slowly so a later restart is what recovers.
AUTH_RETRY_SECONDS = 10 * 60.0
#: Discord asks for a 1–5 s pause before re-identifying after a non-resumable op 9.
INVALID_SESSION_MIN_SECONDS = 1.0
INVALID_SESSION_MAX_SECONDS = 5.0
#: READY lists every guild the bot is in; the websockets default (1 MiB) is tight for that.
MAX_FRAME_BYTES = 4 * 1024 * 1024

#: Status codes reported to the Host. Generic names: the Host maps them to user-facing text
#: the same way for every channel ("network unreachable" ≠ "token rejected").
ERROR_AUTH = "CHANNEL_PROVIDER_AUTH_FAILED"
ERROR_NETWORK = "CHANNEL_PROVIDER_NETWORK_UNREACHABLE"
ERROR_INTENT = "CHANNEL_PROVIDER_INTENT_MISSING"
ERROR_TRANSPORT = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
ERROR_UNAVAILABLE = "CHANNEL_PROVIDER_UNAVAILABLE"


class CloseAction(Enum):
    RESUME = "resume"
    REIDENTIFY = "reidentify"
    AUTH_FAILED = "auth_failed"
    INTENT_MISSING = "intent_missing"
    FATAL = "fatal"


def classify_close(code: int | None) -> CloseAction:
    if code == CLOSE_AUTH_FAILED:
        return CloseAction.AUTH_FAILED
    if code == CLOSE_DISALLOWED_INTENTS:
        return CloseAction.INTENT_MISSING
    if code in (CLOSE_INVALID_SEQ, CLOSE_SESSION_TIMED_OUT):
        return CloseAction.REIDENTIFY
    if code in (CLOSE_INVALID_SHARD, CLOSE_SHARDING_REQUIRED, CLOSE_INVALID_API_VERSION, CLOSE_INVALID_INTENTS):
        return CloseAction.FATAL
    return CloseAction.RESUME


def backoff_seconds(attempt: int, rand: Callable[[], float] = random.random) -> float:
    ceiling = min(BACKOFF_MAX_SECONDS, BACKOFF_BASE_SECONDS * (2 ** max(attempt, 0)))
    return max(BACKOFF_BASE_SECONDS, ceiling * rand())


def close_code(error: BaseException) -> int | None:
    """The close code a ``websockets`` ConnectionClosed carries, if any."""
    received = getattr(error, "rcvd", None)
    code = getattr(received, "code", None) if received is not None else getattr(error, "code", None)
    return code if isinstance(code, int) else None
