"""样例 y22（第 2 阶段 C1 批）：可变字体（fvar 含 wght 轴、没有单独的粗体字面文件）加粗时 WPS 的字宽。

r8–r10：没有粗体字面的东亚字体（宋体 / 黑体 / 仿宋）加粗，WPS 按常规字宽 ×(1+1/256) 排。
一份本机真实文档的粗体段落落在可变字体上（OS/2 fsSelection 不带 BOLD，worker 报 hasBoldFace=false），WPS 却按 1em 排。
这里用本机装的两款 CJK 可变字体（Noto Serif SC / Noto Sans SC）与对照组（宋体：合成粗体；微软雅黑：有粗体字面），
各 10.5 / 16pt × 常规 / 加粗：n 个汉字 + 汉字，可用宽 n+slack em（slack = 0.03 / 0.06，小于 n/256 em）。
第 1 行 n 字 = 加粗不加宽；n−1 字 = 按合成粗体加宽。左对齐、无网格、不压缩，避免挤压干扰。
第 2 轮（y22_vf_bold_sweep）细扫余量；第 3 轮（y22_bold_upm）用 upm 1000 / 2048 的静态无粗体字面字体
区分「每字 1/256 em」与「每字 1 个字体设计单位」。
"""

from ooxml_body import p, r
from ooxml_package import sect, settings_xml, styles_xml
from sample_base import CHARS_PER_LINE, ideographs, right_indent, with_hint

VF_FONTS = ("Noto Serif SC", "Noto Sans SC", "宋体", "微软雅黑")
SIZES = (21, 32)
VF_SLACKS = (0.03, 0.06)
TAIL = 8


def vf_bold_doc():
    parts, labels = [], []
    for font in VF_FONTS:
        for sz in SIZES:
            n = CHARS_PER_LINE[sz]
            for bold in (False, True):
                for slack in VF_SLACKS:
                    run = with_hint(r(ideographs(n + TAIL), eastAsia=font, latin=font, sz=sz, b=bold), "eastAsia")
                    parts.append(p([run], jc="left", right=right_indent(sz, n + slack), firstLine=0, left=0))
                    labels.append({"kind": "vfbold", "font": font, "sz": sz, "bold": bold, "slack": slack, "n": n})
    settings = settings_xml().replace('w:val="compressPunctuation"', 'w:val="doNotCompress"', 1)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
            "labels": labels}


# 第二轮：第一轮可变字体加粗 10.5pt slack 0.03 推走、0.06 放下，16pt 都放下——有加宽但远小于合成粗体。
# 每行字数 n 取 10 / 30（10.5pt）、10 / 20（16pt），slack 0–0.05 em 每 0.01：加宽随字数增长 = 逐字，不变 = 每行常量。
SWEEP_N = {21: (10, 30), 32: (10, 20)}
SWEEP_SLACKS = (0.0, 0.01, 0.02, 0.03, 0.04, 0.05)


def vf_bold_sweep_doc():
    parts, labels = [], []
    for font in VF_FONTS[:2]:
        for sz in SIZES:
            for n in SWEEP_N[sz]:
                for bold, slacks in ((False, (0.0,)), (True, SWEEP_SLACKS)):
                    for slack in slacks:
                        run = with_hint(r(ideographs(n + TAIL), eastAsia=font, latin=font, sz=sz, b=bold), "eastAsia")
                        parts.append(p([run], jc="left", right=right_indent(sz, n + slack), firstLine=0, left=0))
                        labels.append({"kind": "vfbold", "font": font, "sz": sz, "bold": bold, "slack": slack, "n": n})
    settings = settings_xml().replace('w:val="compressPunctuation"', 'w:val="doNotCompress"', 1)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
            "labels": labels}


# 第三轮：细扫的可行区间 (0.001, 0.00133] em/字恰好合 「每字加 1 个字体设计单位」（Noto upm 1000），
# 宋体 / 黑体 / 仿宋 upm 256 的 1/256 也是 1 个单位。用没有粗体字面、upm 不是 256 的静态字体分辨「1/256 em」与「1 单位」：
# 等线 Light / 微软雅黑 Light（2048）、Noto Sans SC Medium / Source Han Serif SC Heavy（1000），对照微软雅黑（有粗体）。
UPM_FONTS = ("DengXian Light", "Microsoft YaHei Light", "Noto Sans SC Medium", "Source Han Serif SC Heavy", "微软雅黑")
UPM_CASES = ((21, 10), (21, 30), (32, 20))
UPM_SLACKS = (0.0, 0.01, 0.02, 0.03, 0.05)


def bold_upm_doc():
    parts, labels = [], []
    for font in UPM_FONTS:
        for sz, n in UPM_CASES:
            for bold, slacks in ((False, (0.0,)), (True, UPM_SLACKS)):
                for slack in slacks:
                    run = with_hint(r(ideographs(n + TAIL), eastAsia=font, latin=font, sz=sz, b=bold), "eastAsia")
                    parts.append(p([run], jc="left", right=right_indent(sz, n + slack), firstLine=0, left=0))
                    labels.append({"kind": "vfbold", "font": font, "sz": sz, "bold": bold, "slack": slack, "n": n})
    settings = settings_xml().replace('w:val="compressPunctuation"', 'w:val="doNotCompress"', 1)
    return {"body": "".join(parts), "final_sect": sect(grid=None), "styles": styles_xml(sz=21), "settings": settings,
            "labels": labels}


SAMPLES = {
    "y22_vf_bold": ("可变字体加粗的字宽：Noto Serif SC / Noto Sans SC 对照宋体、微软雅黑", vf_bold_doc),
    "y22_vf_bold_sweep": ("可变字体加粗：行字数 × 余量细扫", vf_bold_sweep_doc),
    "y22_bold_upm": ("无粗体字面、upm ≠ 256 的字体加粗：1/256 em 还是 1 个设计单位", bold_upm_doc),
}
