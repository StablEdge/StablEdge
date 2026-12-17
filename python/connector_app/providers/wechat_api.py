"""iLink 的线协议细节：端点、请求头、错误判定。

与业务逻辑分开是因为这一层几乎全是**别人定的常量**：改动只可能来自微信侧，而不是我们的
需求。把它们集中在一处，出问题时对着官方客户端逐字比对就够了。

请求头里的三个标识（``iLink-App-Id`` / ``iLink-App-ClientVersion`` /
``base_info.channel_version``）与宿主 ``src-tauri/src/channel/wechat_login.rs`` 是**同一套
常量的两份实现**：扫码在宿主、收发在这里，两个进程各自直连微信，没有能共享的运行时。改任
一处都要同步另一处，否则表现为"扫码能过、收消息被拒"。
"""

import base64
import random

from connector_app.providers.base import ProviderPayloadError
from connector_app.transport import TransportResponse

#: 登录前的固定域名。登录成功后服务端会给一个就近接入点，业务请求都走那个。
FIXED_BASE_URL = "https://ilinkai.weixin.qq.com"
#: CDN 的兜底域名；服务端通常会直接给完整 URL，给不出时才用它拼。
CDN_BASE_URL = "https://novac2c.cdn.weixin.qq.com/c2c"

ENDPOINT_GET_UPDATES = "ilink/bot/getupdates"
ENDPOINT_SEND_MESSAGE = "ilink/bot/sendmessage"
ENDPOINT_GET_UPLOAD_URL = "ilink/bot/getuploadurl"
ENDPOINT_GET_CONFIG = "ilink/bot/getconfig"
ENDPOINT_SEND_TYPING = "ilink/bot/sendtyping"
ENDPOINT_NOTIFY_START = "ilink/bot/msg/notifystart"
ENDPOINT_NOTIFY_STOP = "ilink/bot/msg/notifystop"

APP_ID = "bot"
#: ``(major << 16) | (minor << 8) | patch``，对齐官方客户端 2.4.6。见宿主侧同名常量的说明。
CLIENT_VERSION = 132102
CHANNEL_VERSION = "2.4.6"
BOT_AGENT = "StablEdge"

#: 默认长轮询时长；服务端会在响应里给出它想要的值，之后按它走。
DEFAULT_LONGPOLL_MS = 35000
#: 长轮询之外再留一点余量，否则每一轮都以客户端超时收场。
LONGPOLL_SLACK_SECONDS = 10.0

#: 消息类型（``MessageItem.type``）。11/12 是出站专用的工具调用，我们不发。
ITEM_TEXT = 1
ITEM_IMAGE = 2
ITEM_VOICE = 3
ITEM_FILE = 4
ITEM_VIDEO = 5

#: ``message_type``：谁发的。
MESSAGE_TYPE_USER = 1
MESSAGE_TYPE_BOT = 2
#: ``message_state``：这条消息是否已完整。
MESSAGE_STATE_FINISH = 2

#: 上传时的媒体类型（``getuploadurl.media_type``）。
UPLOAD_IMAGE = 1
UPLOAD_VIDEO = 2
UPLOAD_FILE = 3

#: token 失效。服务端只有这一个错误码有明确语义，且 ``ret`` 与 ``errcode`` 两处都可能出现。
STALE_TOKEN_ERRCODE = -14


def base_info() -> dict[str, object]:
    return {"channel_version": CHANNEL_VERSION, "bot_agent": BOT_AGENT}


def post_headers(token: str) -> dict[str, str]:
    """一次 POST 需要的全部头。

    ``X-WECHAT-UIN`` 是 ``base64(十进制随机 uint32)``——官方客户端每次请求现随机一个，用途
    没有公开说明，但形状是协议的一部分。不手动设 ``Content-Length``：交给 HTTP 库算，官方
    客户端曾因为手写它被新版运行时拒绝。
    """
    return {
        "content-type": "application/json",
        "AuthorizationType": "ilink_bot_token",
        "X-WECHAT-UIN": _uin(),
        "iLink-App-Id": APP_ID,
        "iLink-App-ClientVersion": str(CLIENT_VERSION),
        "Authorization": f"Bearer {token}",
    }


def _uin() -> str:
    return base64.b64encode(str(random.getrandbits(32)).encode("ascii")).decode("ascii")


def endpoint(base_url: str, path: str) -> str:
    return f"{base_url.rstrip('/')}/{path}"


class StaleTokenError(ProviderPayloadError):
    """bot token 已失效。

    单独一个类型是因为它的处置方式与其它失败**完全不同**：重试没有意义，而且官方客户端会
    就此停掉该账号一小时——继续拉只会让服务端更确定这是个坏客户端。用户必须重新扫码。
    """


def unwrap(response: TransportResponse, error_code: str) -> dict[str, object]:
    """校验一次 iLink 响应并返回它的 body。

    约定是 ``ret == 0 and errcode == 0``；HTTP 200 配一个非零 ``ret`` 是最常见的失败形状，
    只看状态码会把它当成成功。
    """
    body = response.body
    if not (200 <= response.status < 300):
        raise ProviderPayloadError(f"{error_code}_HTTP_{response.status}")
    ret = body.get("ret")
    errcode = body.get("errcode")
    if STALE_TOKEN_ERRCODE in (ret, errcode):
        raise StaleTokenError("CHANNEL_PROVIDER_WECHAT_TOKEN_STALE")
    if _nonzero(ret) or _nonzero(errcode):
        # 不带 errmsg：它是服务端原文，可能回显请求内容。错误码足以定位。
        raise ProviderPayloadError(f"{error_code}_{ret if _nonzero(ret) else errcode}")
    return body


def _nonzero(value: object) -> bool:
    return isinstance(value, int) and value != 0
