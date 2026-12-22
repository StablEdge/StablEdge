#!/usr/bin/env python3
"""按 macOS Big Sur+ 图标模板重排 App 图标（仅 macOS）。

背景：Windows/Linux 磁贴习惯"铺满整块"，而 macOS 的 Launchpad / Dock / Finder
不会自动给 App 图标裁圆角，图标必须**自带**四周透明边距 + 圆角卡片，否则会比系统
图标大一圈（老系统启动台尤为明显）。

做法：取现有 1024 徽标（白底蓝 `S_`），抠出蓝色徽标 bbox，居中放进一张符合 Apple
栅格的白色圆角卡片（1024 画布内 824×824、圆角 ~185、四周各留 100px 透明边距），
再由 iconutil 生成 icon.icns。不改 Windows `.ico` 与 Store 磁贴。

用法：
    python3 scripts/make-macos-icon.py [源1024png] [输出1024png]
默认源取 src-tauri/icons 现有 icns 里的 1024 帧，输出到 /tmp。
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

CANVAS = 1024
# Apple 栅格：内容圆角矩形 824×824，四周 100px 透明边距，圆角半径 ~185。
CARD = 824
MARGIN = (CANVAS - CARD) // 2
RADIUS = 185
CARD_BG = (255, 255, 255, 255)  # 白色卡片（与现有品牌一致）
# 徽标占画布的最大边比例（相对 1024）；卡片内留边距。
GLYPH_MAX_FRAC = 0.56
WHITE_THRESHOLD = 244  # 判定"近白"背景（min 通道 >= 该值视为背景）


def load_rgb_on_white(path: Path) -> Image.Image:
    img = Image.open(path).convert("RGBA")
    if img.size != (CANVAS, CANVAS):
        img = img.resize((CANVAS, CANVAS), Image.LANCZOS)
    bg = Image.new("RGBA", img.size, (255, 255, 255, 255))
    return Image.alpha_composite(bg, img).convert("RGB")


def glyph_bbox(rgb: Image.Image) -> tuple[int, int, int, int]:
    """非近白像素（即蓝色徽标）的紧致 bbox。"""
    px = rgb.load()
    w, h = rgb.size
    minx, miny, maxx, maxy = w, h, 0, 0
    found = False
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if min(r, g, b) < WHITE_THRESHOLD:
                found = True
                if x < minx:
                    minx = x
                if y < miny:
                    miny = y
                if x > maxx:
                    maxx = x
                if y > maxy:
                    maxy = y
    if not found:
        raise SystemExit("源图未检测到非白徽标像素")
    return minx, miny, maxx + 1, maxy + 1


def build(src: Path, out: Path) -> None:
    rgb = load_rgb_on_white(src)
    box = glyph_bbox(rgb)
    glyph = rgb.crop(box)

    # 等比缩放，使较长边 = GLYPH_MAX_FRAC * 画布。
    target = int(CANVAS * GLYPH_MAX_FRAC)
    gw, gh = glyph.size
    scale = target / max(gw, gh)
    ng = (max(1, round(gw * scale)), max(1, round(gh * scale)))
    glyph = glyph.resize(ng, Image.LANCZOS)

    base = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    draw = ImageDraw.Draw(base)
    draw.rounded_rectangle(
        [MARGIN, MARGIN, CANVAS - MARGIN - 1, CANVAS - MARGIN - 1],
        radius=RADIUS,
        fill=CARD_BG,
    )
    # 徽标背景本身近白，直接贴到白卡片上无缝（抗锯齿边同样对白）。
    ox = (CANVAS - glyph.width) // 2
    oy = (CANVAS - glyph.height) // 2
    base.paste(glyph, (ox, oy))
    base.save(out)
    print(f"written {out} glyph_bbox={box} glyph_size={glyph.size}")


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/tmp/se_icon.iconset/icon_512x512@2x.png")
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("/tmp/mac_icon_1024.png")
    build(src, out)
