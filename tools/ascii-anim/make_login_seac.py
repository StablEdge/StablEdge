"""从登录背景视频抽出每格亮度，写成 src/assets/anim/login.seac。

现有渲染器每格只采一个点（视频 960×720，一格 10 px，96×72 格），所以只存格子中心的亮度。
视频里约 96% 的格子是双摆混沌区的逐像素随机噪声，存下来压不动：判成噪声的格写 255，
运行时按格子哈希现生成（统计：均值 0.5、标准差 0.129、约 4 秒去相关）。
正文逐格排列（同一格的时间序列连在一起），比逐帧排列压完小约 30%。

源视频：0.4.6 起不再随包，可以用 tools/login-bg-video-generator.html 重新生成，
或者从 git 历史取：git show e79d1560f:src/assets/video/login.mp4 > login.mp4

用法：python make_login_seac.py <login.mp4> <输出 login.seac>
依赖：opencv-python、numpy；装了 brotli 时顺带打印 tauri 嵌入时（brotli q9）的体积。
"""

import json
import sys
from pathlib import Path

import cv2
import numpy as np

import seac_format as seac

CELL_PX = 10
# 格子中心取 2×2 像素的平均。
CENTRE_HALF = 1
# 格内相邻像素相关系数低于它、且标准差高于 NOISE_STD_MIN 的判为噪声格。
NOISE_AUTOCORR_MAX = 0.35
NOISE_STD_MIN = 25.0
VARIANCE_FLOOR = 1e-3
SRC_FPS = 60
# 隔一帧取一帧：30 fps。按数据帧率重画时，30 fps 看着和 60 fps 没区别，CPU 减半。
FRAME_STEP = 2
LEVELS = 32
BYTE_RANGE = 256
TAURI_BROTLI_QUALITY = 9


def cell_values(gray: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """一帧灰度图 → (每格中心亮度, 每格是否噪声)。"""
    h, w = (gray.shape[0] // CELL_PX) * CELL_PX, (gray.shape[1] // CELL_PX) * CELL_PX
    b = gray[:h, :w].reshape(h // CELL_PX, CELL_PX, w // CELL_PX, CELL_PX).swapaxes(1, 2).astype(np.float32)
    mid = CELL_PX // 2
    centre = b[:, :, mid - CENTRE_HALF:mid + CENTRE_HALF, mid - CENTRE_HALF:mid + CENTRE_HALF].mean(axis=(2, 3))
    std = b.std(axis=(2, 3))
    dev = b - b.mean(axis=(2, 3), keepdims=True)
    ac = (dev[:, :, :, :-1] * dev[:, :, :, 1:]).mean(axis=(2, 3)) / np.maximum(std ** 2, VARIANCE_FLOOR)
    return centre, (std > NOISE_STD_MIN) & (ac < NOISE_AUTOCORR_MAX)


def read_frames(path: str) -> np.ndarray:
    """逐帧读视频，只留要用的帧，量化成 0..LEVELS-1，噪声格写 NOISE_VALUE。返回 (帧, 行, 列)。"""
    cap = cv2.VideoCapture(path)
    out = []
    index = 0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if index % FRAME_STEP == 0:
            centre, noise = cell_values(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY))
            q = np.minimum((centre / BYTE_RANGE * LEVELS).astype(np.uint8), LEVELS - 1)
            q[noise] = seac.NOISE_VALUE
            out.append(q)
        index += 1
    cap.release()
    if not out:
        raise SystemExit(f"读不到视频帧：{path}")
    return np.stack(out)


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    q = read_frames(sys.argv[1])
    n, gh, gw = q.shape
    flags = seac.FLAG_LOOP | seac.FLAG_NOISE | seac.FLAG_CELL_MAJOR
    blob = seac.pack(seac.KIND_LOGIN, q.transpose(1, 2, 0).tobytes(), (gw, gh), n,
                     SRC_FPS / FRAME_STEP, LEVELS, flags)
    out = Path(sys.argv[2])
    seac.write(out, blob)
    meta = {"file": out.name, "grid": [gw, gh], "frames": n, "fps": SRC_FPS / FRAME_STEP,
            "levels": LEVELS, "noiseShare": round(float((q == seac.NOISE_VALUE).mean()), 4), "rawBytes": len(blob)}
    try:
        import brotli
        meta["brotliQ9Bytes"] = len(brotli.compress(blob, quality=TAURI_BROTLI_QUALITY))
    except ImportError:
        pass
    print(json.dumps(meta, ensure_ascii=False))


if __name__ == "__main__":
    main()
