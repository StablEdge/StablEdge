"""WeCom AI bot (智能机器人, API mode, long connection) wire constants.

Source of truth: the official Node SDK ``WecomTeam/aibot-node-sdk`` and WeCom docs 101463
(long connection), 100719 (receiving messages) and 91770 (markdown_v2). See
``docs/review-logs/2026-11-01-企业微信接入方式调研.md`` for why this route was chosen.
"""

PROVIDER_SLUG = "wecom"
WS_URL = "wss://openws.work.weixin.qq.com"

CMD_SUBSCRIBE = "aibot_subscribe"
CMD_PING = "ping"
CMD_MSG_CALLBACK = "aibot_msg_callback"
CMD_EVENT_CALLBACK = "aibot_event_callback"
CMD_RESPOND = "aibot_respond_msg"
CMD_SEND = "aibot_send_msg"
CMD_UPLOAD_INIT = "aibot_upload_media_init"
CMD_UPLOAD_CHUNK = "aibot_upload_media_chunk"
CMD_UPLOAD_FINISH = "aibot_upload_media_finish"

#: Pushed when another client subscribed with the same bot: only one long connection may
#: live per bot, so reconnecting would just kick the other one off in turn.
EVENT_DISCONNECTED = "disconnected_event"

CHAT_TYPE_SINGLE = "single"
CHAT_TYPE_GROUP = "group"
PEER_TYPE_DM = "dm"
PEER_TYPE_GROUP = "group"

HEARTBEAT_INTERVAL_S = 30.0
#: Consecutive unanswered pings before the socket is declared dead (SDK default).
MAX_MISSED_PONGS = 2
RECONNECT_BASE_S = 1.0
RECONNECT_MAX_S = 30.0
#: Subscribe refusals in a row before the loop stops hammering a wrong Secret.
MAX_AUTH_FAILURES = 5
#: How long to park after ``MAX_AUTH_FAILURES``; only fixing the Secret helps by then.
AUTH_PARK_S = 60 * 60.0
#: Every request frame waits this long for its receipt (SDK default).
ACK_TIMEOUT_S = 5.0

#: Byte ceiling of one ``stream.content`` / ``markdown.content`` (UTF-8).
MAX_CONTENT_BYTES = 20480
#: Replies via the callback's ``req_id`` are accepted this long after the message arrived.
REPLY_WINDOW_S = 24 * 60 * 60
#: Per-conversation send budget shared by replies and pushes: 30 / minute.
RATE_WINDOW_S = 60.0
RATE_PER_PEER = 30
#: Slots an in-progress stream frame must leave free, so the final frame always fits.
RATE_RESERVED_FOR_FINAL = 2
#: Errcodes WeCom uses for "too many calls"; they are retryable, everything else is not.
RATE_LIMIT_ERRCODES = frozenset({45009, 45033})

UPLOAD_CHUNK_BYTES = 512 * 1024
MAX_UPLOAD_CHUNKS = 100
MAX_UPLOAD_BYTES = UPLOAD_CHUNK_BYTES * MAX_UPLOAD_CHUNKS
#: The SDK numbers chunks from 0 (its type comment says 1; the implementation wins).
FIRST_CHUNK_INDEX = 0
UPLOAD_KIND_IMAGE = "image"
UPLOAD_KIND_FILE = "file"
IMAGE_SUFFIXES = frozenset({"jpg", "jpeg", "png", "gif", "bmp"})

#: Inbound payload ceiling; anything larger is dropped before normalisation.
MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
#: AES-256-CBC PKCS#7 block used by WeCom media (32-byte padding, not the usual 16).
AES_PAD_BLOCK = 32
AES_IV_BYTES = 16

# Error codes (registered in docs/error-codes.md).
ERR_AUTH_FAILED = "CHANNEL_PROVIDER_AUTH_FAILED"
ERR_NETWORK_UNREACHABLE = "CHANNEL_PROVIDER_NETWORK_UNREACHABLE"
ERR_TRANSPORT_FAILED = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
ERR_PAYLOAD_INVALID = "CHANNEL_PROVIDER_PAYLOAD_INVALID"
ERR_EVENT_TOO_LARGE = "CHANNEL_EVENT_TOO_LARGE"
ERR_EDIT_UNSUPPORTED = "CHANNEL_EDIT_UNSUPPORTED"
ERR_ATTACHMENT_INVALID = "CHANNEL_ATTACHMENT_INVALID"
ERR_SUPERSEDED = "CHANNEL_PROVIDER_WECOM_SUPERSEDED"
ERR_RATE_LIMITED = "CHANNEL_PROVIDER_WECOM_RATE_LIMITED"
ERR_UPLOAD_FAILED = "CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED"
ERR_DOWNLOAD_FAILED = "CHANNEL_PROVIDER_WECOM_DOWNLOAD_FAILED"
ERR_PROVIDER = "CHANNEL_PROVIDER_WECOM_ERROR"

#: Generic message flag the Host sets on in-progress streamed pushes (``stream_reply.rs``
#: ``PARTIAL_FLAG``). Absent on the final edit, which is what closes a WeCom stream.
MESSAGE_PARTIAL_KEY = "partial"
#: Open (unfinished) streams remembered per account; a stream that never finished is dropped
#: oldest-first rather than kept forever.
MAX_OPEN_STREAMS = 64
#: In a group the bot only hears messages that @-mention it, and the mention is the first token.
GROUP_MENTION_PATTERN = r"^@\S+\s*"
UNSUPPORTED_NOTE = "[对方发来一条 {msgtype} 消息，当前无法读取其内容]"
