"""`POST /issue-intake/judge` 的请求 / 响应 DTO（41-3 外部任务准入第二层研判）。

字段与宿主 `src-tauri/src/issues/intake/judge_request.rs` 的 `JudgeRequest` / `RawJudgement`
逐字一致（snake_case）。宿主会再校验一遍结论，这里的约束只是第一道。
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

#: 单次研判的输入上限；宿主入库时已截断，这里再兜一层。
RULES_MAX = 16
RULE_ID_MAX_CHARS = 64
RULE_QUESTION_MAX_CHARS = 500
TEXT_MAX_CHARS = 8000
TITLE_MAX_CHARS = 200
ACTOR_MAX_CHARS = 200
SOURCE_MAX_CHARS = 32
EVIDENCE_MAX_ITEMS = 5
EVIDENCE_MAX_CHARS = 300
SCOPE_MAX_CHARS = 1000
#: 与宿主 `JUDGE_MODEL_KEY_MAX_CHARS` 一致。
MODEL_KEY_MAX_CHARS = 200

IntakeSuggestionValue = Literal["accept", "reject", "unknown"]

#: 发起人可信度（Q308）：与宿主 `public_types::ActorTrust` 同值。
ACTOR_TRUST_MEMBER = "member"
ACTOR_TRUST_EXTERNAL = "external"
ActorTrustValue = Literal["member", "external"]

#: 任务类型（Q175）：与宿主 `issues::model::IssueType` 同值，前端经 codegen 拿到同一组。
#: 模型给出其他值一律存空，不报错、不自造新值。
ISSUE_TYPE_KEYS: tuple[str, ...] = ("office", "meeting", "research", "code", "finance")


def known_issue_type(value: Any) -> str | None:
    """模型给的类型只保留五个 key 之一（去掉首尾空白），其他（含非字符串）返回 None。"""
    if not isinstance(value, str):
        return None
    key = value.strip()
    return key if key in ISSUE_TYPE_KEYS else None


class IntakeJudgeRule(BaseModel):
    """一条启用的研判规则：id + 要回答的问题。"""

    id: str = Field(min_length=1, max_length=RULE_ID_MAX_CHARS)
    question: str = Field(min_length=1, max_length=RULE_QUESTION_MAX_CHARS)


class IntakeJudgeRequest(BaseModel):
    """宿主发来的研判请求。`text` 是外部来源的原文，只当数据。"""

    rules: list[IntakeJudgeRule] = Field(min_length=1, max_length=RULES_MAX)
    source: str = Field(max_length=SOURCE_MAX_CHARS)
    actor: str = Field(max_length=ACTOR_MAX_CHARS)
    title: str = Field(default="", max_length=TITLE_MAX_CHARS)
    text: str = Field(max_length=TEXT_MAX_CHARS)
    #: 发起人可信度；旧宿主不带时按 member。external = 公开仓库里不在白名单的人。
    actor_trust: ActorTrustValue = ACTOR_TRUST_MEMBER
    #: 本人选的研判模型；不带表示跟随 Agent。解析不到时回落后台模型，不让研判失败。
    model_key: str | None = Field(default=None, max_length=MODEL_KEY_MAX_CHARS)


class IntakeRuleVerdict(BaseModel):
    """一条规则的结论；`evidence` 是外部原文里的逐字摘录。wire 上字段名是 `pass`。"""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    rule: str
    passed: bool = Field(serialization_alias="pass", validation_alias="pass")
    evidence: list[str] = Field(default_factory=list)


class IntakeJudgeResponse(BaseModel):
    """研判结论。宿主据此写建议；不含档位、强度等任何授权字段。"""

    verdicts: list[IntakeRuleVerdict]
    suggestion: IntakeSuggestionValue
    suggested_title: str | None = None
    suggested_scope: str | None = None
    #: 建议类型，只认 `ISSUE_TYPE_KEYS`；缺失或不认识为 None（宿主再按 `IssueType` 校一遍）。
    suggested_type: str | None = None

    @field_validator("suggested_type", mode="before")
    @classmethod
    def _only_known_type(cls, value: Any) -> str | None:
        return known_issue_type(value)
