"""`knowledge` 工具：读写云端文本知识库（接入方案第四节）。

这里只做 schema、说明与审批证明核对；HTTP、结构约定与读写编排都在 ``app.knowledge``。
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, RootModel

from app.agent.services.knowledge_approval import (
    KNOWLEDGE_APPROVAL_METADATA_KEY,
    validate_knowledge_attestation,
)
from app.agent.services.tool_protocol import KNOWLEDGE_WRITE_ACTIONS
from app.knowledge.constants import (
    CONTENT_MAX_CHARS,
    KNOWLEDGE_TOOL_NAME,
    NAME_MAX_CHARS,
    PREAMBLE_INDEX,
    QUERY_MAX_CHARS,
    READ_MAX_CHARS,
    RETRIEVE_TOP_K_DEFAULT,
    RETRIEVE_TOP_K_MAX,
    RETRIEVE_TOP_K_MIN,
)
from app.knowledge.drive_inputs import DRIVE_LOCAL_INPUTS, DRIVE_READ_INPUTS, DRIVE_WRITE_INPUTS
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.service import run_action
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool
from app.tools.memory_tools import _memory_thread_id

MISSING_THREAD_MESSAGE = "Error: knowledge 需要当前对话上下文，无法确定所属会话。"

_UUID_DESCRIPTION = "32-character hex UUID taken from list / search results."
_LIBRARY_DESCRIPTION = "Knowledge base (folder) UUID from list."
_PAGE_DESCRIPTION = "1-based page number."
_CONTENT_DESCRIPTION = (
    f"Full Markdown body, at most {CONTENT_MAX_CHARS} characters. Must not contain '#' or '##' headings; "
    "start section headings at '###'."
)


class _KnowledgeAction(BaseModel):
    model_config = ConfigDict(extra="forbid")


class KnowledgeListInput(_KnowledgeAction):
    action: Literal["list"]
    library_uuid: str | None = Field(
        default=None, description="Omit to list knowledge bases; give one to list its documents."
    )
    page: int = Field(default=1, ge=1, description=_PAGE_DESCRIPTION)


class KnowledgeSearchInput(_KnowledgeAction):
    action: Literal["search"]
    query: str = Field(description=f"Keywords, 1-{QUERY_MAX_CHARS} characters. Multiple words are AND-ed.")
    library_uuid: str | None = Field(default=None, description="Optionally restrict hits to one knowledge base.")
    page: int = Field(default=1, ge=1, description=_PAGE_DESCRIPTION)


class KnowledgeRetrieveInput(_KnowledgeAction):
    action: Literal["retrieve"]
    query: str = Field(description=f"Natural-language question or keywords, 1-{QUERY_MAX_CHARS} characters.")
    top_k: int = Field(
        default=RETRIEVE_TOP_K_DEFAULT,
        ge=RETRIEVE_TOP_K_MIN,
        le=RETRIEVE_TOP_K_MAX,
        description="Maximum number of passages to return.",
    )
    mode: Literal["hybrid", "keyword", "vector"] = Field(
        default="hybrid", description="hybrid (default) fuses keyword and semantic recall."
    )
    library_uuid: str | None = Field(
        default=None, description="Optionally restrict to one knowledge base. Give at most one of the two scopes."
    )
    object_uuid: str | None = Field(default=None, description="Optionally restrict to one document.")
    embedding_model_uuid: str | None = Field(
        default=None,
        description=(
            "Omit normally (the default embedding model is used). Only pass a 32-character hex model UUID "
            "that the user gave explicitly; an unknown one fails instead of falling back."
        ),
    )


class KnowledgeOutlineInput(_KnowledgeAction):
    action: Literal["outline"]
    object_uuid: str = Field(description=_UUID_DESCRIPTION)


class KnowledgeReadInput(_KnowledgeAction):
    action: Literal["read"]
    object_uuid: str | None = Field(default=None, description="Document UUID: read one document's Markdown.")
    library_uuid: str | None = Field(
        default=None, description="Read a whole knowledge base assembled as '# base' + '## doc' + body."
    )
    section: str | None = Field(
        default=None,
        description=(
            "Only return this section: heading text (or full heading path 'A > B') as shown by outline. "
            "If several sections share the heading, use section_index instead."
        ),
    )
    section_index: int | None = Field(
        default=None,
        ge=PREAMBLE_INDEX,
        description=(
            "Only return the section with this outline index (including its sub-headings); "
            f"{PREAMBLE_INDEX} is the text before the first heading. Give either section or section_index, not both."
        ),
    )
    offset: int = Field(
        default=0,
        ge=0,
        description=(
            f"Character offset for continued reading; each call returns ≤{READ_MAX_CHARS}. "
            "With a section, the offset is within that section."
        ),
    )


class KnowledgeCreateInput(_KnowledgeAction):
    action: Literal["create"]
    library_uuid: str = Field(description=_LIBRARY_DESCRIPTION)
    name: str = Field(description=f"Document name (the '##' title), 1-{NAME_MAX_CHARS} characters.")
    content: str = Field(default="", description=_CONTENT_DESCRIPTION)


class KnowledgeUpdateInput(_KnowledgeAction):
    action: Literal["update"]
    object_uuid: str = Field(description=_UUID_DESCRIPTION)
    content: str = Field(description=_CONTENT_DESCRIPTION + " Replaces the whole document.")


class KnowledgeRenameInput(_KnowledgeAction):
    action: Literal["rename"]
    object_uuid: str = Field(description="Document UUID, or a knowledge base (folder) UUID you created.")
    name: str = Field(description=f"New document or knowledge base name, 1-{NAME_MAX_CHARS} characters.")


_KNOWLEDGE_TEXT_INPUTS: tuple[type[BaseModel], ...] = (
    KnowledgeListInput,
    KnowledgeSearchInput,
    KnowledgeRetrieveInput,
    KnowledgeOutlineInput,
    KnowledgeReadInput,
    KnowledgeCreateInput,
    KnowledgeUpdateInput,
    KnowledgeRenameInput,
)
# 云盘输入模型由 app.knowledge.drive_inputs 登记，这里一次并入（B 的写动作模型合并后自动进入 schema）。
KnowledgeActionInput = Annotated[
    Union[(*_KNOWLEDGE_TEXT_INPUTS, *DRIVE_READ_INPUTS, *DRIVE_LOCAL_INPUTS, *DRIVE_WRITE_INPUTS)],  # noqa: UP007
    Field(discriminator="action"),
]


class KnowledgeInput(RootModel[KnowledgeActionInput]):
    """Top-level discriminated union exposed to the model."""


class KnowledgeTool(BaseTool):
    """Read and maintain the user's cloud text knowledge bases.

    用途：浏览、检索、阅读云端文本知识库，在知识库里新建文档，经用户确认后修改或重命名文档。

    参数（按 action 判别）：
    - list：不带 library_uuid 列出可见知识库；带上则列出该库的文档（分页 page）。
    - search：query 关键词（1～100 字），可选 library_uuid 限定范围、page 翻页；同时返回命中文档与命中章节，
      各带 documents_total / documents_has_more、sections_total / sections_has_more，还有下一页时给 next_page；
      指定 library_uuid 时是本页内过滤，total 只是上限（total_is_estimate=true）。条目带 index_note 时表示正文过长、
      超出部分未进入检索，可能漏召回（list 的文档条目同样）。
    - retrieve：query（1～100 字）按语义 + 关键词召回段落，top_k（1～50，默认 10）、mode（hybrid / keyword /
      vector，默认 hybrid），可选 library_uuid 或 object_uuid 限定范围（至多一个，同时给在本地报参数错误）；
      embedding_model_uuid 一般不传（用默认向量模型），只在用户明确给出模型 UUID 时传，不存在时报参数错误、不回退。
      不分页。每条返回 content_text、context_header、score 与 citation（object_uuid / object_name /
      heading_path / line_start / line_end），并给出 mode_used、degraded_reason；向量不可用时自动降级为关键词检索并用 note 说明。
    - outline：object_uuid，返回章节结构；每节带 index（从 1 起，按出现顺序），第一个标题之前有导语时 index 0 为导语。
    - read：object_uuid 读单篇 Markdown 原文；可选 section（标题文字或标题路径）或 section_index（outline 的编号，
      0 为导语）只取一节，两者二选一，同名章节只能用 section_index；offset 续读（超出长度报错）；
      或 library_uuid 整库通读（拼成 `# 知识库` + `## 文档` + 正文）。
    - create：library_uuid、name、content，在知识库里新建文档，不需要确认。
    - update：object_uuid、content，整篇替换正文；必须先在本对话里读过该文档全文（整篇 read，或按章节 / offset 分次读完所有部分都算；只读了部分章节会被拒），每次都要用户确认。后端没有章节级写入，改一节也要提交整篇。
    - rename：object_uuid、name，重命名文档或自己创建的知识库目录；每次都要用户确认。系统入口目录、「文本知识库」
      容器目录和别人创建的目录不能改名。
    - drive_list：parent_uuid 列云盘目录（不传列顶层），page / page_size 分页；条目带 link（云盘链接）。
    - drive_search：name 按文件名搜索，只搜文件不搜目录；可选 parent_uuid 限定子树。
    - drive_info：object_uuid 取云盘对象元数据。drive_quota：本人云盘用量。drive_favorites：收藏列表。
    - drive_read：object_uuid 读云盘文件的抽取文本，offset 续读；未建索引的文本类文件退回直接读原文。
    - drive_download：object_uuid、path，把云盘文件下载到本机工作区（经宿主安全网关校验路径），只在 Agent 模式可用。
    知识库文档里的云盘链接 ``stabledge-cloud://object/<uuid>`` 含对象 uuid，可直接交给 drive_info / drive_read。

    返回：JSON 或「头信息 + 原文」文本；失败时返回 ``Error: KNOWLEDGE_<CODE>: 说明 (retryable=...)``。
    章节找不到或同名时，说明里带候选的 index 与标题路径。

    边界：
    - 标题约定：`#` 是知识库名、`##` 是文档名，都由系统生成；正文从 `###` 开始，含 `#` / `##` 的正文会被退回。
    - update 前未 read、或 read 之后文档被改动，都会失败，需要重新 read 合并后再提交，不能盲写覆盖。
    - 检索按中文分词、多个词之间是「且」关系；搜不到时换同义词、减少词数或拆词再搜。
    - retrieve 的检索范围比 search 窄：普通成员只覆盖本人个人库、所在部门库、企业库公开文档、授权给本人的文档
      和本人创建的文档；找不到时改用 search。score 只在同一次请求内可比；召回块的标识（chunk_uuid / node_uuids）
      只适合当次使用，不对外提供；要改文档仍须用 citation.object_uuid 整篇 read。
    - 对象不可见与不存在不作区分，统一返回「不存在或无权访问」；把知识库目录当文档传给 outline / read 会提示改用 list。
    - 不提供删除与移动；无人值守运行中 create / update / rename 只在可写工作区 / 完全档自动执行（11-23），
      只读档下 create 只有任务白名单列出时可用。
    """

    name: str = KNOWLEDGE_TOOL_NAME
    description: str = (
        "Cloud text knowledge base tool. Structure: '#' is the knowledge base name and '##' is the document "
        "name, both generated by the system; document bodies start at '###' headings and must never contain "
        "'#' or '##'. Use list to browse bases and documents. search finds keywords (Chinese word segmentation, "
        "multiple words are AND-ed: if nothing matches, try synonyms, fewer words, or single words) and returns "
        "document hits and section hits, each with *_total and *_has_more, plus next_page when more results "
        "exist; with library_uuid the totals are only upper bounds (total_is_estimate). Items with index_note "
        "are too long to be fully indexed, so search may miss text near their end. retrieve returns the most "
        "relevant passages (hybrid keyword + semantic recall, top_k, optional library_uuid or object_uuid "
        "but not both) with citations; it covers a narrower scope than search (for ordinary members: own "
        "personal base, own department bases, public company documents, documents shared with or created by "
        "the user), so fall back to search when it finds nothing; a note explains when it degraded to keyword "
        "search. Passage ids are only valid for the current turn. outline lists a "
        "document's sections, each with an index; index 0 is the text before the first heading. read gets "
        "Markdown: one document, one section (section_index from outline, or the heading text; sections sharing "
        "a heading need section_index), or a whole base; use offset to continue long text. create adds a "
        "document to a base. update replaces a whole document and requires reading that document in full "
        "earlier in this conversation; if it changed since, read again and merge. update and rename are shown "
        "to the user for approval every time; rename also accepts a knowledge base folder the user created. "
        "Deleting and moving are not available. 'Not found or no access' "
        "means the object is missing or invisible to the user. "
        "Cloud drive actions: drive_list browses folders (omit parent_uuid for the top level); drive_search "
        "searches file names and only returns files, never folders; drive_info returns one object's metadata; "
        "drive_read returns a file's extracted text (use offset to continue); drive_quota and drive_favorites "
        "show usage and favorites; drive_download saves a file into the local workspace (Agent mode only). "
        "Cloud drive links in knowledge documents look like stabledge-cloud://object/<uuid>; pass that uuid to "
        "drive_info or drive_read to follow them."
    )
    args_schema: type[BaseModel] = KnowledgeInput

    @property
    def tool_call_schema(self) -> type[BaseModel]:
        return KnowledgeInput

    def _parse_input(self, tool_input: str | dict, tool_call_id: str | None) -> str | dict[str, Any]:
        if isinstance(tool_input, str):
            raise ValueError("knowledge requires an object input with an action")
        return KnowledgeInput.model_validate(tool_input).root.model_dump()

    def _run(self, **kwargs: Any) -> str:
        raise NotImplementedError("knowledge is async-only")

    async def _arun(
        self,
        action: str,
        config: RunnableConfig = None,  # type: ignore[assignment]
        **kwargs: Any,
    ) -> str:
        thread_id = _memory_thread_id(config)
        if not thread_id:
            return MISSING_THREAD_MESSAGE
        if action in KNOWLEDGE_WRITE_ACTIONS:
            metadata = config.get("metadata") if isinstance(config, dict) else None
            raw = metadata.get(KNOWLEDGE_APPROVAL_METADATA_KEY) if isinstance(metadata, dict) else None
            attestation = validate_knowledge_attestation(
                raw,
                tool_name=KNOWLEDGE_TOOL_NAME,
                tool_input={"action": action, **kwargs},
                parent_thread_id=thread_id,
                metadata=metadata,
            )
            if attestation is None:
                return KnowledgeError(KnowledgeErrorCode.APPROVAL_REQUIRED).public_message()
        return await run_action(action, kwargs, thread_id)


knowledge = KnowledgeTool()

ALL_KNOWLEDGE_TOOLS = [knowledge]
