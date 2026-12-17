"""Screenshot tool — captures desktop screen via the Rust Security Gateway."""

from app.config import config
from app.primitives.tools import tool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


@tool
async def take_screenshot(monitor: int | None = None) -> str:
    """Take a desktop screenshot and return a screenshot file path per monitor.

    Screenshots are saved in the current chat's input attachment directory. If you can see images directly, they are
    attached automatically right after this tool result; keep working and do not end your turn to wait for them.
    Otherwise read them with analyze_image. The returned paths can also go to
    text_file / terminal; to show one to the other party, register it with artifact_report (in remote chats the host
    sends registered files into the chat automatically).

    All monitors are captured by default so you do not see only the primary screen on multi-monitor machines. Pass monitor
    only when the user names a specific screen; to understand the whole desktop, look at every returned screenshot, not just the first.

    Use only when the user explicitly asks for a screenshot or you need to see what is on screen.

    Args:
        monitor: optional monitor number (0 = first); leave empty for all monitors.
    """
    proxy = _proxy()
    tid = current_thread_id.get()
    try:
        result = await proxy.capture_screenshot(thread_id=tid, monitor_index=monitor)
        screenshots = result.get("screenshots")
        if isinstance(screenshots, list) and screenshots:
            lines = [
                f"已截取 {len(screenshots)}/{result.get('monitor_count', len(screenshots))} 块显示器。"
                "需要理解整个桌面时，请逐张查看以下全部截图："
            ]
            for item in screenshots:
                if not isinstance(item, dict):
                    continue
                lines.append(
                    "显示器 {index}: {name} ({size} bytes)\n路径: {path}".format(
                        index=item.get("monitor_index", "?"),
                        name=item.get("file_name", "screenshot.jpg"),
                        size=item.get("file_size", 0),
                        path=item.get("path", ""),
                    )
                )
            return "\n".join(lines)
        # 兼容尚未升级的 Host 返回结构。
        path = result.get("path", "")
        name = result.get("file_name", "screenshot.jpg")
        size = result.get("file_size", 0)
        return f"截图已保存: {name} ({size} bytes)\n路径: {path}"
    except Exception as e:
        return f"截图失败: {e}"


ALL_SCREENSHOT_TOOLS = [take_screenshot]
