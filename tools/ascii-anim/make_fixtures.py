"""生成读取端单测用的小样本（tools/ascii-anim/fixtures/），一份好的、几份坏的。

好样本：4×3 格、2 帧、30 fps、32 级，含一个噪声格；同样的内容出逐格、逐帧两种排列，
读出来逐帧排列后必须一样，期望值写在 expected.json。
坏样本：每份只坏一处，读取端都要当载入失败。

用法：python make_fixtures.py [输出目录，默认本目录下 fixtures/]
"""

import json
import sys
from pathlib import Path

import numpy as np

import seac_format as seac

GRID_W, GRID_H, FRAMES = 4, 3, 2
FPS = 30.0
LEVELS = 32
NOISE_CELL = (1, 2)  # (行, 列)
WRONG_MAGIC = b"SEAD"
WRONG_VERSION = seac.VERSION + 1
SHORT_HEADER_BYTES = 10
EXTRA_OVERFLOW_BYTES = 1 << 20
MAGIC_END = len(seac.MAGIC)
VERSION_OFFSET = 4
KIND_OFFSET = 5
EXTRA_LEN_OFFSET = 20
EXTRA_LEN_BYTES = 4


def frames() -> np.ndarray:
    """(帧, 行, 列)：值 = 帧×12 + 行×4 + 列，噪声格写 255。"""
    f = np.arange(FRAMES * GRID_H * GRID_W, dtype=np.uint8).reshape(FRAMES, GRID_H, GRID_W)
    f[:, NOISE_CELL[0], NOISE_CELL[1]] = seac.NOISE_VALUE
    return f


def good(cell_major: bool) -> bytes:
    f = frames()
    flags = seac.FLAG_LOOP | seac.FLAG_NOISE | (seac.FLAG_CELL_MAJOR if cell_major else 0)
    body = (f.transpose(1, 2, 0) if cell_major else f).tobytes()
    return seac.pack(seac.KIND_LOGIN, body, (GRID_W, GRID_H), FRAMES, FPS, LEVELS, flags)


def patch(blob: bytes, offset: int, value: bytes) -> bytes:
    return blob[:offset] + value + blob[offset + len(value):]


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("fixtures")
    ok = good(cell_major=True)
    samples = {
        "ok-cell-major.seac": ok,
        "ok-frame-major.seac": good(cell_major=False),
        "bad-magic.seac": patch(ok, 0, WRONG_MAGIC),
        "bad-version.seac": patch(ok, VERSION_OFFSET, bytes([WRONG_VERSION])),
        "bad-kind.seac": patch(ok, KIND_OFFSET, bytes([seac.KIND_RESERVED_SPLASH])),
        "bad-truncated-body.seac": ok[:-1],
        "bad-short-header.seac": ok[:SHORT_HEADER_BYTES],
        "bad-extra-overflow.seac": patch(ok, EXTRA_LEN_OFFSET,
                                         EXTRA_OVERFLOW_BYTES.to_bytes(EXTRA_LEN_BYTES, "little")),
    }
    assert ok[:MAGIC_END] == seac.MAGIC
    for name, blob in samples.items():
        seac.write(out / name, blob)
    expected = {
        "grid": [GRID_W, GRID_H], "frames": FRAMES, "fps": FPS, "levels": LEVELS,
        "flagsCellMajor": seac.FLAG_LOOP | seac.FLAG_NOISE | seac.FLAG_CELL_MAJOR,
        "noiseCell": {"row": NOISE_CELL[0], "col": NOISE_CELL[1]},
        "frameMajorBody": frames().reshape(-1).tolist(),
        "bad": {name: name.removeprefix("bad-").removesuffix(".seac") for name in samples if name.startswith("bad-")},
    }
    (out / "expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(samples)} 份样本写到 {out}")


if __name__ == "__main__":
    main()
