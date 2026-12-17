"""批注 / 修订目视对照：python review_shots.py --samples <清单目录> --out <输出目录> --shots <截图目录>

对 review 样例逐页拼图：左 WPS「显示标记」（默认气泡）| 中 WPS 行内修订 | 右 我方 markup；
另拼一张 我方 markup-dark | markup-zoom150 | original 对 WPS original。统一缩放到同一高度，写 <shots>/<name>-pN.png。
"""

import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw

TARGET_H = 1100
GAP = 16
LABEL_H = 28
BG = (235, 235, 235)


def _load(path: Path) -> Image.Image | None:
    return Image.open(path).convert("RGB") if path.exists() else None


def _strip(images: list[tuple[str, Image.Image | None]]) -> Image.Image | None:
    present = [(t, im.resize((round(im.width * TARGET_H / im.height), TARGET_H))) for t, im in images if im]
    if not present:
        return None
    width = sum(im.width for _, im in present) + GAP * (len(present) + 1)
    canvas = Image.new("RGB", (width, TARGET_H + LABEL_H + GAP), BG)
    draw = ImageDraw.Draw(canvas)
    x = GAP
    for title, im in present:
        draw.text((x, 6), title, fill=(0, 0, 0))
        canvas.paste(im, (x, LABEL_H))
        x += im.width + GAP
    return canvas


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--shots", required=True)
    args = ap.parse_args()
    out, shots = Path(args.out), Path(args.shots)
    shots.mkdir(parents=True, exist_ok=True)
    wps_png, ours_png = out / "wps" / "png", out / "ours" / "png"
    index = []
    for s in json.loads((Path(args.samples) / "samples.json").read_text(encoding="utf-8")):
        if not s.get("review") or s.get("heavy"):
            continue
        name = s["name"]
        for page in range(1, 50):
            row = [(f"WPS markup p{page}", _load(wps_png / f"{name}-markup-p{page}.png")),
                   (f"WPS inline p{page}", _load(wps_png / f"{name}-inline-p{page}.png")),
                   (f"ours markup p{page}", _load(ours_png / f"{name}-markup-p{page}.png"))]
            if not any(im for _, im in row):
                break
            img = _strip(row)
            if img:
                img.save(shots / f"{name}-p{page}.png")
                index.append(f"{name}-p{page}.png")
            extra = _strip([(f"WPS original p{page}", _load(wps_png / f"{name}-original-p{page}.png")),
                            (f"ours original p{page}", _load(ours_png / f"{name}-original-p{page}.png")),
                            (f"ours dark p{page}", _load(ours_png / f"{name}-markup-dark-p{page}.png")),
                            (f"ours zoom150 p{page}", _load(ours_png / f"{name}-markup-zoom150-p{page}.png"))])
            if extra:
                extra.save(shots / f"{name}-p{page}-views.png")
    (shots / "index.txt").write_text("\n".join(index) + "\n", encoding="utf-8")
    print(f"{len(index)} pages -> {shots}")


if __name__ == "__main__":
    main()
