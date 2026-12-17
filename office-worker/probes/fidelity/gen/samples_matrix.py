"""特性矩阵最小样例 k：行高 = 字体组合 × 文字类别 × 字号，每份文档固定一种行距规则与网格。

每段 3 行左右，便于量段内行距（基线差）与段首基线位置；段落标签写进 samples.json 的 labels，
按段落序号与 WPS / 我方测量结果对应（文档里没有表格，段序号即文档顺序）。
"""

from corpus import cn
from ooxml_body import p, r
from ooxml_package import sect, styles_xml

FONT_CONFIGS = [
    ("Times New Roman", "宋体"),
    ("Arial", "微软雅黑"),
    ("Calibri", "等线"),
    ("宋体", "宋体"),
    ("微软雅黑", "微软雅黑"),
    ("Times New Roman", "黑体"),
]
SIZES = [21, 24, 32]
EN_TEXT = (
    "The committee reviewed the quarterly report and agreed that the project should proceed as planned, "
    "subject to a final budget review by the finance department before the end of next month."
)
TEXT_KINDS = {
    "cn": lambda i: cn(i) + cn(i + 1),
    "en": lambda i: EN_TEXT,
    "mix": lambda i: "本季度营业收入为12.6亿元，同比增长18.5%，项目采用Kubernetes与PostgreSQL 16部署，"
    "预计于2027年6月30日前完成验收（Acceptance Test）并投入使用。",
}
RULES = {
    "single": {},
    "multi15": {"line": 360, "lineRule": "auto"},
    "exact20": {"line": 400, "lineRule": "exact"},
    "atleast15": {"line": 300, "lineRule": "atLeast"},
}
# 固定行距下基线在行内的位置要用不同行高校验（只跑无网格）。
EXACT_EXTRA = {
    "exact28": {"line": 560, "lineRule": "exact"},
    "exact12": {"line": 240, "lineRule": "exact"},
}
RULES_ALL = {**RULES, **EXACT_EXTRA}


def matrix_doc(rule: str, grid: str | None):
    def build():
        parts, labels = [], []
        i = 0
        for latin, ea in FONT_CONFIGS:
            for kind, text_of in TEXT_KINDS.items():
                for sz in SIZES:
                    parts.append(p([r(text_of(i), latin=latin, eastAsia=ea, sz=sz)], **RULES_ALL[rule]))
                    labels.append({"latin": latin, "eastAsia": ea, "text": kind, "sz": sz, "rule": rule, "grid": grid or "none"})
                    i += 1
        return {"body": "".join(parts), "final_sect": sect(grid=grid), "styles": styles_xml(sz=21), "labels": labels}

    return build


SAMPLES = {
    f"k_{rule}_{grid or 'nogrid'}": (f"行高矩阵：{rule} × 网格 {grid or '无'}", matrix_doc(rule, grid))
    for rule in RULES
    for grid in (None, "lines")
}
SAMPLES.update({f"k_{rule}_nogrid": (f"行高矩阵：{rule} × 网格 无", matrix_doc(rule, None)) for rule in EXACT_EXTRA})
