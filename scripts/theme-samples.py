"""内置示例主题的素材生成与自检（src-tauri/resources/theme-samples/<名>/）。manifest.json 是唯一手写源头。
  python scripts/theme-samples.py check    对比度自检（与 src-tauri/src/theme/contrast.rs 同一算法）和体积统计
  python scripts/theme-samples.py render   重画 preview.png（左半浅色、右半深色）与 assets/images/ 下的纹理
纹理按固定种子生成，重跑结果不变。宿主用 include_bytes! 内嵌这些文件，总量要 ≤ 400 KB（samples_tests.rs 有断言）。
"""

from __future__ import annotations

import json
import random
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SAMPLES_DIR = ROOT / "src-tauri" / "resources" / "theme-samples"
TEMPLATE = ROOT / "python" / "app" / "skills" / "builtin" / "theme-creator" / "templates" / "manifest.json"
INDEX_CSS = ROOT / "src" / "index.css"
SAMPLE_IDS = ("warm-paper", "midnight-contrast")
MAX_TOTAL_BYTES = 400 * 1024
PREVIEW_SIZE = (640, 400)

# 与 contrast.rs 的 OFFICIAL_LIGHT / OFFICIAL_DARK、PAIRS 一致。
OFFICIAL = {
    "light": {"--fg": "#18181b", "--fg-muted": "#5f5f69", "--surface": "#ffffff", "--on-accent": "#ffffff",
              "--wna-primary": "#1677ff"},
    "dark": {"--fg": "#d8d8de", "--fg-muted": "#9a9aa4", "--surface": "#09090b", "--on-accent": "#ffffff",
             "--wna-primary": "#3c89ff"},
}
PAIRS = (("--fg", "--surface", 4.5), ("--on-accent", "--wna-primary", 4.5), ("--fg-muted", "--surface", 3.0))

Rgba = tuple[float, float, float, float]


def parse_literal(raw: str) -> Rgba | None:
    value = raw.strip().lower()
    if value == "transparent":
        return (0.0, 0.0, 0.0, 0.0)
    if value.startswith("#"):
        digits = value[1:] if len(value) != 4 else "".join(c * 2 for c in value[1:])
        digits += "ff" if len(digits) == 6 else ""
        if len(digits) != 8:
            return None
        return tuple(int(digits[i : i + 2], 16) / 255 for i in range(0, 8, 2))  # type: ignore[return-value]
    match = re.fullmatch(r"rgba?\(([^)]*)\)", value)
    if match:
        parts = [p for p in re.split(r"[\s,/]+", match.group(1).strip()) if p]
        r, g, b = (float(p) / 255 for p in parts[:3])
        a = (float(parts[3].rstrip("%")) / (100 if parts[3].endswith("%") else 1)) if len(parts) > 3 else 1.0
        return (r, g, b, a)
    return None


def resolver(tokens: dict[str, str], fallback: dict[str, str]):
    """按名字取色：跟 var() 链、算一层 color-mix(in srgb, A p%, B)；主题没写的取 fallback。"""

    def value(raw: str | None, depth: int) -> Rgba | None:
        if raw is None or depth > 8:
            return None
        var = re.fullmatch(r"var\((--[a-z0-9-]+)\)", raw.strip())
        if var:
            return value(tokens.get(var.group(1), fallback.get(var.group(1))), depth + 1)
        mix = re.fullmatch(r"color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+)\)", raw.strip())
        if not mix:
            return parse_literal(raw)
        first, second, weight = value(mix.group(1), depth + 1), value(mix.group(3), depth + 1), float(mix.group(2)) / 100
        if first is None or second is None:
            return None
        return tuple(first[i] * weight + second[i] * (1 - weight) for i in range(4))  # type: ignore[return-value]

    return lambda name: value(tokens.get(name, fallback.get(name)), 0)


def composite(top: Rgba, bottom: Rgba) -> Rgba:
    a = top[3]
    return (top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1.0)


def luminance(color: Rgba) -> float:
    channel = lambda v: v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2])


def contrast(a: Rgba, b: Rgba) -> float:
    la, lb = sorted((luminance(a), luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def contrast_rows(manifest: dict) -> list[tuple[str, str, str, float | None, float]]:
    base = manifest.get("base", "both")
    modes = [m for m in ("light", "dark") if base == "both" or base == m]
    rows = []
    for mode in modes:
        resolve = resolver(manifest.get("tokens", {}).get(mode, {}), OFFICIAL[mode])
        surface = parse_literal(OFFICIAL[mode]["--surface"])
        for fg, bg, minimum in PAIRS:
            bg_color, fg_color = resolve(bg), resolve(fg)
            ratio = None
            if bg_color and fg_color and surface:
                bg_solid = composite(bg_color, surface)
                ratio = round(contrast(composite(fg_color, bg_solid), bg_solid), 2)
            rows.append((mode, fg, bg, ratio, minimum))
    return rows


def css_defaults() -> dict[str, dict[str, str]]:
    css = re.sub(r"/\*.*?\*/", "", INDEX_CSS.read_text(encoding="utf-8"), flags=re.DOTALL)

    def block(selector: str) -> dict[str, str]:
        out: dict[str, str] = {}
        for match in re.finditer(rf"(?m)^\s*{selector}\s*\{{", css):
            depth, i = 1, match.end()
            while depth and i < len(css):
                depth += {"{": 1, "}": -1}.get(css[i], 0)
                i += 1
            for m in re.finditer(r"(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);", css[match.end() : i - 1]):
                out.setdefault(m.group(1), " ".join(m.group(2).split()))
        return out

    light = block(":root")
    return {"light": light, "dark": {**light, **block(r"\.dark")}}


# ---- 纹理：透明底的半透明图案，明暗共用一张图，底色由面板色决定 ----
TEXTURE_SIZE = (960, 600)


def save_palette(img: Image.Image, path: Path, colors: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.quantize(colors=colors, method=Image.Quantize.FASTOCTREE).save(path, optimize=True)


def paper_texture() -> Image.Image:
    """暖纸：稀疏的褐色纤维和细点，轻微模糊。"""
    rng = random.Random(20460)
    img = Image.new("RGBA", TEXTURE_SIZE, (140, 98, 60, 0))
    draw = ImageDraw.Draw(img)
    w, h = TEXTURE_SIZE
    for _ in range(900):
        x, y, half_len = rng.randrange(w), rng.randrange(h), rng.randint(8, 30) // 2
        dx, dy = rng.choice([(1, 0), (2, 1), (1, 1), (2, -1)])
        draw.line((x, y, x + dx * half_len, y + dy * half_len), fill=(140, 98, 60, rng.randint(40, 90)))
    for _ in range(2400):
        draw.point((rng.randrange(w), rng.randrange(h)), fill=(120, 84, 50, rng.randint(50, 110)))
    return img.filter(ImageFilter.GaussianBlur(0.7))


def grid_texture() -> Image.Image:
    """深夜网格：16px 点阵，每 5 格一条淡蓝主线。"""
    img = Image.new("RGBA", TEXTURE_SIZE, (122, 162, 255, 0))
    draw = ImageDraw.Draw(img)
    w, h = TEXTURE_SIZE
    for step in range(0, max(w, h), 80):
        draw.line((0, step, w, step), fill=(122, 162, 255, 46))
        draw.line((step, 0, step, h), fill=(122, 162, 255, 46))
    draw.point([(x, y) for y in range(0, h, 16) for x in range(0, w, 16)], fill=(122, 162, 255, 120))
    return img


TEXTURES = {"warm-paper": ("paper.png", paper_texture), "midnight-contrast": ("grid.png", grid_texture)}

# ---- 预览图 ----


class Palette:
    """一种明暗下的取值：主题写了用主题的，没写用 index.css 的官方值。"""

    def __init__(self, manifest: dict, mode: str, defaults: dict[str, str]):
        self.tokens = manifest.get("tokens", {}).get(mode, {})
        self.defaults = defaults
        self.resolve = resolver(self.tokens, defaults)

    def rgb(self, name: str, under: tuple[int, int, int]) -> tuple[int, int, int]:
        color = self.resolve(name) or (1.0, 0.0, 1.0, 1.0)
        bottom = (under[0] / 255, under[1] / 255, under[2] / 255, 1.0)
        return tuple(round(c * 255) for c in composite(color, bottom)[:3])  # type: ignore[return-value]

    def px(self, name: str, fallback: float = 8.0, depth: int = 0) -> float:
        raw = str(self.tokens.get(name, self.defaults.get(name, ""))).strip()
        var = re.fullmatch(r"var\((--[a-z0-9-]+)\)", raw)
        if var and depth < 8:
            return self.px(var.group(1), fallback, depth + 1)
        num = re.fullmatch(r"([\d.]+)(px|rem|em)", raw)
        return float(num.group(1)) * (1 if num.group(2) == "px" else 16) if num else fallback


def textured(size: tuple[int, int], base: tuple[int, int, int], tex: Image.Image, veil: float) -> Image.Image:
    """面板底色 → 纹理（cover）→ 按 veil 不透明度再盖一层面板底色；近似 P7 的区块背景。"""
    layer = Image.new("RGBA", size, base + (255,))
    scale = max(size[0] / tex.width, size[1] / tex.height)
    cover = tex.resize((round(tex.width * scale), round(tex.height * scale)), Image.Resampling.LANCZOS)
    layer.alpha_composite(cover.crop((0, 0) + size))
    layer.alpha_composite(Image.new("RGBA", size, base + (round(veil * 255),)))
    return layer


def half(manifest: dict, mode: str, defaults: dict[str, str], tex: Image.Image | None) -> Image.Image:
    w, h = PREVIEW_SIZE[0] // 2, PREVIEW_SIZE[1]
    pal = Palette(manifest, mode, defaults)
    regions = manifest.get("regions", {})
    app = pal.rgb("--surface-app", pal.rgb("--surface", (255, 255, 255) if mode == "light" else (0, 0, 0)))
    img = Image.new("RGBA", (w, h), app + (255,))
    if tex is not None and "app" in regions:
        img = textured((w, h), app, tex, regions["app"].get("veil", 0.35))
    draw = ImageDraw.Draw(img)
    bar = lambda box, color: draw.rounded_rectangle(box, radius=3, fill=color)
    # 侧栏：Logo、选中行、对话列表
    draw.rounded_rectangle((12, 14, 30, 32), radius=pal.px("--radius-md", 6), fill=pal.rgb("--wna-primary", app))
    bar((38, 20, 74, 26), pal.rgb("--sidebar-fg", app))
    selected = pal.rgb("--surface-row-selected", app)
    draw.rounded_rectangle((8, 50, 82, 68), radius=pal.px("--radius-md", 6), fill=selected)
    bar((14, 56, 68, 62), pal.rgb("--sidebar-fg", selected))
    for i, width in enumerate((52, 60, 44, 56, 38)):
        bar((14, 80 + i * 18, 14 + width, 86 + i * 18), pal.rgb("--fg-muted", app))
    # 对话区
    box = (88, 8, w - 8, h - 8)
    size = (box[2] - box[0], box[3] - box[1])
    surface = pal.rgb("--workspace-conversation-surface", app)
    panel = Image.new("RGBA", size, surface + (255,))
    if tex is not None and "conversation" in regions:
        panel = textured(size, surface, tex, regions["conversation"].get("veil", 0.72))
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), radius=pal.px("--radius-pane", 10), fill=255)
    img.paste(panel, box[:2], mask)
    border = pal.rgb("--border-default", surface)
    draw.rounded_rectangle(box, radius=pal.px("--radius-pane", 10), outline=border)
    bubble = pal.rgb("--user-message-bg", surface)
    draw.rounded_rectangle((178, 24, w - 18, 64), radius=pal.px("--radius-bubble"), fill=bubble)
    for top, inset in ((36, 30), (48, 60)):
        bar((190, top, w - inset, top + 6), pal.rgb("--fg", bubble))
    for i, width in enumerate((196, 170, 184)):
        bar((100, 80 + i * 14, 100 + width, 86 + i * 14), pal.rgb("--fg", surface))
    card = pal.rgb("--chat-block-bg", surface)
    draw.rounded_rectangle((100, 130, w - 18, 196), radius=pal.px("--radius-chat-block"), fill=card, outline=border)
    draw.ellipse((112, 142, 128, 158), fill=pal.rgb("--wna-primary", card))
    bar((136, 147, 220, 153), pal.rgb("--fg", card))
    for top, right, under, name in ((170, 270, card, "--fg-muted"), (182, 240, card, "--fg-muted"),
                                    (212, 288, surface, "--fg-secondary"), (226, 250, surface, "--fg-secondary")):
        bar((112 if under == card else 100, top, right, top + 6), pal.rgb(name, under))
    composer = pal.rgb("--chat-composer-bg", surface)
    draw.rounded_rectangle((98, 312, w - 16, 384), radius=pal.px("--radius-chat-composer", 16), fill=composer, outline=border)
    bar((112, 328, 230, 334), pal.rgb("--fg-muted", composer))
    accent = pal.rgb("--wna-primary", composer)
    draw.ellipse((w - 50, 346, w - 26, 370), fill=accent)
    draw.polygon([(w - 42, 352), (w - 32, 358), (w - 42, 364)], fill=pal.rgb("--on-accent", accent))
    return img


def render_preview(manifest: dict, tex: Image.Image | None) -> Image.Image:
    defaults = css_defaults()
    out = Image.new("RGBA", PREVIEW_SIZE)
    out.paste(half(manifest, "light", defaults["light"], tex), (0, 0))
    out.paste(half(manifest, "dark", defaults["dark"], tex), (PREVIEW_SIZE[0] // 2, 0))
    return out.convert("RGB")


# ---- 入口 ----


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def render() -> None:
    for sample in SAMPLE_IDS:
        folder = SAMPLES_DIR / sample
        manifest = load(folder / "manifest.json")
        name, make = TEXTURES[sample]
        rel = f"assets/images/{name}"
        if rel not in {region.get("image") for region in manifest.get("regions", {}).values()}:
            sys.exit(f"{sample}: manifest 的 regions 没有引用 {rel}")
        tex = make()
        save_palette(tex, folder / rel, 48)
        save_palette(render_preview(manifest, tex), folder / "preview.png", 96)
        print(f"{sample}: 已写 preview.png、{rel}")


def check() -> int:
    failed = 0
    targets = [(sample, SAMPLES_DIR / sample / "manifest.json") for sample in SAMPLE_IDS]
    for label, path in targets + [("template", TEMPLATE)]:
        print(f"== {label}")
        for mode, fg, bg, ratio, minimum in contrast_rows(load(path)):
            ok = ratio is not None and ratio >= minimum
            failed += not ok
            print(f"  {mode:5} {fg:13} / {bg:13} {ratio if ratio is not None else '无法计算':>6} (≥{minimum}) {'通过' if ok else '未达标'}")
    total = 0
    for sample in SAMPLE_IDS:
        files = {p.name: p.stat().st_size for p in sorted((SAMPLES_DIR / sample).rglob("*")) if p.is_file()}
        total += sum(files.values())
        print(f"{sample}: {sum(files.values())} 字节（" + "、".join(f"{k} {v}" for k, v in files.items()) + "）")
    print(f"内嵌总量 {total} 字节，上限 {MAX_TOTAL_BYTES}")
    return 1 if failed or total > MAX_TOTAL_BYTES else 0


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "check"
    sys.exit({"render": render, "check": check}.get(command, lambda: "用法：python scripts/theme-samples.py check|render")())
