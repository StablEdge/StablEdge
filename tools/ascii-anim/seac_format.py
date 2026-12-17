"""`.seac` 字符动画数据的格式常量和写入函数（格式说明见 docs/seac格式.md）。

生成脚本共用这一份；前端读取端的常量在 seacConstants.ts，两边的值必须一致。
"""

import struct
from pathlib import Path

MAGIC = b"SEAC"
VERSION = 1
KIND_LOGIN = 1
# 种类 2 预留给启动画面（0.4.6 不做，启动画面继续用视频），读取端只认种类 1。
KIND_RESERVED_SPLASH = 2

FLAG_LOOP = 1
FLAG_NOISE = 2
FLAG_CELL_MAJOR = 4
# 附加段是亮度表；预留给启动画面，登录页不用。
FLAG_INK_TABLE = 8

NOISE_VALUE = 255
FPS_SCALE = 100
ANCHOR_SUBCELL = 16

# 小端：魔数、版本、种类、格宽、格高、帧数、帧率×100、级数、标志位、锚点 x、锚点 y、附加段字节数。
HEADER = struct.Struct("<4sBBHHHHBBHHI")
HEADER_BYTES = HEADER.size


def pack(kind: int, frames: bytes, grid: tuple[int, int], frame_count: int, fps: float,
         levels: int, flags: int, anchor: tuple[int, int] = (0, 0), extra: bytes = b"") -> bytes:
    """按 v1 格式拼出整份数据；frames 已按 flags 的排列方式排好。"""
    gw, gh = grid
    head = HEADER.pack(MAGIC, VERSION, kind, gw, gh, frame_count, round(fps * FPS_SCALE),
                       levels, flags, anchor[0], anchor[1], len(extra))
    return head + extra + frames


def write(path: Path, blob: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(blob)
