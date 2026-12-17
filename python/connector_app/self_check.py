"""打包产物自检：``channel-connector --self-check``。

# 为什么需要它

连接器的第三方依赖几乎都在函数里才 import——只有用户真的接入某个渠道、真的收发一张图时才会
走到。PyInstaller 漏掉其中一个，构建照样成功、启动照样 healthy，坏掉的只是那一个功能，而且
上层通常会把异常吞成一句"附件没能取到"。``cryptography`` 就这样漏过一次：微信收发图片 / 文件
全部失败，排查时只看得到那句话。

所以门禁必须对着**构建出来的二进制**跑，而不是对着开发环境——开发环境里这些包大多作为别人的
传递依赖碰巧存在。``build.py`` 打完连接器立即调一次，``check-bundle --pre`` 在发版前再调一次。

# 为什么不止是 import

``cryptography`` 的算法实现在原生扩展里，Python 外壳导得进来不代表扩展也被打进了包。所以对
加解密做一次真实的往返，覆盖的是"用户收到一张微信图片"真正会走的那段代码。

# 飞书收消息子进程（Q148）

每个飞书账号的收消息连接跑在连接器**重新启动自己**得到的子进程里（``--lark-worker``）。这条
入口在冻结产物里有没有被打进去、能不能起来，只有真的起一次才知道，所以自检会用产物自己起
一个 worker，喂一行坏凭据，要求它在私有管道上按协议答一句错误再退出——不联网，也不需要 SDK。

本模块顶层只用标准库：``build.py`` 在打包前要读 :data:`RUNTIME_MODULES`，那时还没有这些包。
"""

import importlib
import json
import subprocess
import sys

from connector_app.no_window import no_window_kwargs

#: 运行期才 import 的第三方模块。``build.py`` 用它生成 ``--hidden-import``，自检逐个导入。
#: 新增一处函数内的第三方 import 就要登记在这里，``test_self_check`` 会对账。
RUNTIME_MODULES: tuple[str, ...] = (
    "httpx",
    "websockets",
    "lark_oapi",
    "lark_oapi.ws",
    "cryptography.hazmat.primitives.ciphers",
    # SOCKS5 代理（connector_app/net_proxy.py）：httpx 与 websockets 都是用到时才动态导入它们，
    # 静态分析看不到，PyInstaller 也就不会自己带上。
    "socksio",
    "python_socks.async_.asyncio",
    # 飞书收消息子进程入口（Q148）：冻结态经 ``--lark-worker`` 由 main 转进来；显式登记，
    # 免得哪天 main 改成延迟导入时它从包里悄悄消失。
    "connector_app.lark_worker",
)

SELF_CHECK_FLAG = "--self-check"
#: 往返用的固定密钥与明文；内容无所谓，长度要能走到 PKCS7 的整块填充分支。
_PROBE_KEY = bytes(range(16))
_PROBE_PLAINTEXT = b"stabledge-connector-self-check!!"
#: worker 探针：一行肯定读不成凭据的输入，以及等它答话的上限（onefile 首次解压可能较慢）。
_WORKER_PROBE_INPUT = "self-check\n"
_WORKER_PROBE_TIMEOUT_SECONDS = 60
_WORKER_MODULE = "connector_app.lark_worker"


def _missing_modules() -> list[str]:
    missing: list[str] = []
    for name in RUNTIME_MODULES:
        try:
            importlib.import_module(name)
        except Exception as error:
            missing.append(f"{name}: {type(error).__name__}")
    return missing


def _media_round_trip() -> str | None:
    """微信 CDN 媒体的加解密往返；返回失败原因，成功返回 ``None``。"""
    from connector_app.providers import wechat_media

    try:
        restored = wechat_media.decrypt(wechat_media.encrypt(_PROBE_PLAINTEXT, _PROBE_KEY), _PROBE_KEY)
    except Exception as error:
        return f"wechat media crypto: {type(error).__name__}"
    return None if restored == _PROBE_PLAINTEXT else "wechat media crypto: round trip mismatch"


def _worker_probe() -> str | None:
    """起一个真实的飞书 worker 子进程，确认它按私有管道协议答话；返回失败原因。"""
    try:
        lark_worker = importlib.import_module(_WORKER_MODULE)
    except Exception as error:
        return f"lark worker entry: {type(error).__name__}"
    try:
        result = subprocess.run(
            lark_worker.worker_command(),
            input=_WORKER_PROBE_INPUT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=lark_worker.worker_cwd(),
            timeout=_WORKER_PROBE_TIMEOUT_SECONDS,
            **no_window_kwargs(),
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return f"lark worker process: {type(error).__name__}"
    expected = {"type": "error", "code": lark_worker.CREDENTIALS_UNREADABLE}
    try:
        answered = json.loads(result.stdout.splitlines()[0]) if result.stdout else None
    except json.JSONDecodeError:
        answered = None
    return None if answered == expected else "lark worker process: unexpected reply"


def run_self_check() -> int:
    """逐项自检，结果以一行 JSON 写到 stdout；全部通过返回 0。"""
    problems = _missing_modules()
    for probe in (_media_round_trip, _worker_probe):
        problem = probe()
        if problem:
            problems.append(problem)
    print(json.dumps({"ok": not problems, "problems": problems}, ensure_ascii=False), flush=True)
    return 0 if not problems else 1


def requested(argv: list[str] | None = None) -> bool:
    return SELF_CHECK_FLAG in (sys.argv[1:] if argv is None else argv)
