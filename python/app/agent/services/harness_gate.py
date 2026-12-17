"""Harness(Agent Complex 档)入口闸的零成本文本判定:琐碎输入与单步问询。

从 ``mode_policy`` 拆出(Q-149 乙,只搬不改行为)。生效判定的单一来源仍是
``mode_policy.resolve_harness``,它调用这里的 ``should_enter_harness``;
``mode_policy`` 原样转出本模块的公开名字,旧 import 路径继续可用。

本模块同样**不依赖** `app.config` / langchain,只有常量与纯判定。
"""

from __future__ import annotations

import re

# ---- 琐碎输入判定(harness 第四道闸) ----
# dev 实测痛点:Complex 档下"你好"/"继续"这类输入也会触发 harness_start 的
# 完整 LLM 规划(产 todos + task_brief),既冗长又烧 token。判定为琐碎输入时
# 本轮回落 Lite(现行 ReAct):问候直接对话,续行指令带完整历史继续干活,
# 都不需要重新编排。
#
# 归一化:小写 + 去掉所有空白/标点(\W 含中英文标点;CJK 属 \w 不受影响)。
HARNESS_TRIVIAL_NORMALIZE_RE = re.compile(r"[\W_]+", re.UNICODE)
# 归一化后按前缀匹配的琐碎话术(问候 / 致谢确认 / 续行指令)。显式枚举,
# 新话术默认不琐碎——宁可多编排一次,不可漏编排真任务。
HARNESS_TRIVIAL_UTTERANCES: tuple[str, ...] = (
    # 问候
    "你好",
    "您好",
    "在吗",
    "在不在",
    "哈喽",
    "嗨",
    "hi",
    "hello",
    "hey",
    "早上好",
    "下午好",
    "晚上好",
    "早安",
    "晚安",
    # 致谢 / 确认
    "谢谢",
    "多谢",
    "辛苦",
    "好的",
    "好滴",
    "嗯",
    "ok",
    "okay",
    "收到",
    "明白",
    "知道了",
    "了解",
    "没问题",
    "thanks",
    "thankyou",
    "thx",
    # 续行指令(已有任务上下文,重新规划纯属浪费)
    "继续",
    "接着",
    "continue",
    "goon",
    "下一步",
    "然后呢",
)
# 前缀匹配后允许的尾缀冗余字符数(吧/呀/啊/啦/～ 之类口语助词)。
# 超过即视为携带实质内容("继续优化整个模块"尾缀 6 字 → 非琐碎,照常编排)。
HARNESS_TRIVIAL_SUFFIX_SLACK = 2

# ---- 入口复杂度裁决(harness 第五道闸,零 LLM 成本) ----
# 根因(docs review-log 2026-06-15):Complex 是 thread sticky 偏好档,前端第二
# 轮仍发 harness=true。旧链路里"本轮是否仍需要编排"被推迟到 harness_start 的
# **昂贵 planner LLM** 判断;一旦历史里带上一轮大产物,planner payload 膨胀把
# model-hub 打成 502,再被通用重试与前端文案放大成三次失败提示。本闸在 planner
# 之前用纯启发式拦掉"明显单步问答/复核/解释/追问",让 harness=true 不再等于
# "每轮必进 planner"。
#
# 判定方向(保守,与 is_trivial_request 同口径):**默认仍进入 harness**,仅当输入
# 明显是单步问询且无编排信号时回落 Lite——延续"宁可多编排,不可漏编排真任务"。
# 子串匹配对小写化后的原文生效(CJK 不受 lower() 影响)。
#
# 编排信号:出现即倾向 Complex(多步/工程改动/批量/验证序列类动作),
# 可否决单步问询信号(如"能帮我重构整个模块吗"虽是疑问句仍属编排)。
HARNESS_COMPLEX_SIGNAL_MARKERS: tuple[str, ...] = (
    "重构",
    "重写",
    "迁移",
    "批量",
    "实现",
    "开发",
    "搭建",
    "集成",
    "部署",
    "打包",
    "发布",
    "重命名",
    "整个项目",
    "端到端",
    "逐个",
    "逐一",
    "一步步",
    "分步骤",
    "测试并",
    "并提交",
    "整改",
    "refactor",
    "implement",
    "migrate",
    "deploy",
)
# 单步问询信号:出现即倾向 Lite(疑问/解释/复核/查看类),但被编排信号否决。
HARNESS_LITE_INTENT_MARKERS: tuple[str, ...] = (
    "为什么",
    "什么意思",
    "是什么",
    "什么区别",
    "怎么",
    "如何",
    "是否",
    "能不能",
    "可以吗",
    "解释",
    "说明一下",
    "介绍一下",
    "查看",
    "看一下",
    "复核",
    "复查",
    "含义",
    "explain",
    "what is",
    "why ",
    "how ",
)
# 疑问句尾缀(对去除首尾空白后的原文判断,保留原文标点)。
HARNESS_QUESTION_SUFFIXES: tuple[str, ...] = ("？", "?", "吗", "呢")


def is_trivial_request(text: str | None) -> bool:
    """判定一条用户输入是否琐碎(问候/确认/续行),不值得整套 harness 编排。

    规则(保守口径,误判方向偏向"非琐碎"):

    1. 归一化(小写、去空白与标点)后为空 → 琐碎;
    2. 以 ``HARNESS_TRIVIAL_UTTERANCES`` 任一前缀开头**且**尾缀冗余不超过
       ``HARNESS_TRIVIAL_SUFFIX_SLACK`` 字符 → 琐碎;
    3. 其余一律非琐碎("你好，帮我重构整个项目"尾缀超限 → 照常编排)。
    """
    normalized = HARNESS_TRIVIAL_NORMALIZE_RE.sub("", (text or "").lower())
    if not normalized:
        return True
    return any(
        normalized.startswith(p) and len(normalized) - len(p) <= HARNESS_TRIVIAL_SUFFIX_SLACK
        for p in HARNESS_TRIVIAL_UTTERANCES
    )


def should_enter_harness(text: str | None) -> bool:
    """本轮输入是否值得进入 harness 编排(planner 之前的零成本入口裁决)。

    与 ``is_trivial_request`` 的关系:trivial 是它的真子集(问候/确认/续行直接
    判否)。本函数在 trivial 之上再拦"明显单步问询"(疑问/解释/复核/查看),
    把"是否需要编排"的判断从昂贵 planner 前移到此处。

    判定(保守,误判方向偏向"进入编排",不漏真任务):

    1. trivial(问候/确认/续行)→ 否;
    2. 出现 ``HARNESS_COMPLEX_SIGNAL_MARKERS`` 任一编排信号 → 是(即便句子是
       疑问句,如"能帮我重构整个模块吗");
    3. 否则,出现单步问询信号或以疑问尾缀结尾 → 否(本轮 Lite 直答);
    4. 其余(陈述句、无明确信号的歧义输入)→ 是,保持"宁可多编排"。
    """
    if is_trivial_request(text):
        return False
    lowered = (text or "").lower()
    stripped = lowered.strip()
    if not stripped:
        return False
    if any(marker in lowered for marker in HARNESS_COMPLEX_SIGNAL_MARKERS):
        return True
    has_lite_intent = any(marker in lowered for marker in HARNESS_LITE_INTENT_MARKERS)
    is_question = stripped.endswith(HARNESS_QUESTION_SUFFIXES)
    if has_lite_intent or is_question:
        return False
    return True
