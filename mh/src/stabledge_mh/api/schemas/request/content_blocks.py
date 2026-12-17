"""
Content block Pydantic models for Claude Messages API.

Matches the official Claude API spec for all 16 content block types:
https://docs.anthropic.com/en/api/messages

Block types:
- TextBlock, ImageBlock, DocumentBlock
- ThinkingBlock, RedactedThinkingBlock
- ToolUseBlock, ToolResultBlock, ServerToolUseBlock
- WebSearchToolResultBlock, WebFetchToolResultBlock
- SearchResultBlock
- CodeExecutionToolResultBlock, BashCodeExecutionToolResultBlock
- ToolSearchToolResultBlock
- ContainerUploadBlockParam
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field, field_validator

from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.utils.openai_media_resolve import normalize_base64_payload

# ---------------------------------------------------------------------------
# Shared sub-types
# ---------------------------------------------------------------------------


class CacheControlEphemeral(BaseModel):
    """
    Ephemeral cache control breakpoint on a content block.

    Marks a content block as a cache breakpoint so Anthropic can store the
    preceding context for future reuse. The ``ttl`` controls how long the
    cached entry is valid.
    """

    type: Literal["ephemeral"] = "ephemeral"
    ttl: Literal["5m", "1h"] = "5m"


# ---------------------------------------------------------------------------
# Citation location params
# ---------------------------------------------------------------------------


class CitationCharLocationParam(BaseModel):
    """
    Citation pointing to a character range within a retrieved document.

    Used when the model cites a specific text segment by character offsets.

    :param cited_text: the exact text that was matched and cited.
    :param document_index: which document in the conversation the citation refers to
        (0-indexed into the list of documents provided or retrieved).
    :param start_char_index: inclusive start offset in the document's text.
    :param end_char_index: exclusive end offset in the document's text.
    :param document_title: optional title of the cited document.
    """

    type: Literal["char_location"] = "char_location"
    cited_text: str
    document_index: int
    start_char_index: int
    end_char_index: int
    document_title: Optional[str] = None


class CitationPageLocationParam(BaseModel):
    """
    Citation pointing to a page range within a retrieved document.

    Used when the model cites a specific page in a PDF or similar paginated document.

    :param cited_text: the exact text that was matched and cited.
    :param document_index: which document the citation refers to.
    :param start_page_number: inclusive start page (1-indexed).
    :param end_page_number: exclusive end page.
    :param document_title: optional title of the cited document.
    """

    type: Literal["page_location"] = "page_location"
    cited_text: str
    document_index: int
    start_page_number: int
    end_page_number: int
    document_title: Optional[str] = None


class CitationContentBlockLocationParam(BaseModel):
    """
    Citation pointing to a specific content block index within a document.

    Used when the model cites a block by its position in the document structure.

    :param cited_text: the exact text that was matched and cited.
    :param document_index: which document the citation refers to.
    :param start_block_index: inclusive start block index.
    :param end_block_index: exclusive end block index.
    :param document_title: optional title of the cited document.
    """

    type: Literal["content_block_location"] = "content_block_location"
    cited_text: str
    document_index: int
    start_block_index: int
    end_block_index: int
    document_title: Optional[str] = None


class CitationWebSearchResultLocationParam(BaseModel):
    """
    Citation pointing to a web search result.

    :param cited_text: the exact text that was matched and cited.
    :param url: URL of the source page.
    :param encrypted_index: encrypted search result index for privacy.
    :param title: optional title of the cited page.
    """

    type: Literal["web_search_result_location"] = "web_search_result_location"
    cited_text: str
    url: str
    encrypted_index: str
    title: Optional[str] = None


class CitationSearchResultLocationParam(BaseModel):
    """
    Citation pointing to a specific search result within a result set.

    :param cited_text: the exact text that was matched and cited.
    :param search_result_index: index into the search result list.
    :param start_block_index: inclusive start block index within the result.
    :param end_block_index: exclusive end block index within the result.
    :param source: source identifier for the search.
    :param title: optional title of the cited result.
    """

    type: Literal["search_result_location"] = "search_result_location"
    cited_text: str
    search_result_index: int
    start_block_index: int
    end_block_index: int
    source: str
    title: Optional[str] = None


TextCitationParam = Union[
    CitationCharLocationParam,
    CitationPageLocationParam,
    CitationContentBlockLocationParam,
    CitationWebSearchResultLocationParam,
    CitationSearchResultLocationParam,
]


class CitationsConfigParam(BaseModel):
    """
    Configuration for document citations on a block.

    :param enabled: whether to enable automatic citation generation for this block.
    """

    enabled: Optional[bool] = None


# ---------------------------------------------------------------------------
# Caller types (tool invocation caller metadata)
# ---------------------------------------------------------------------------


class DirectCaller(BaseModel):
    """
    Tool invocation directly from the model (not from a server-side tool).

    Indicates the model itself decided to call this tool, not triggered by
    a server-side hook or background process.
    """

    type: Literal["direct"] = "direct"


class ServerToolCaller(BaseModel):
    """
    Tool invocation generated by a server-side code execution tool (2025-08-25 version).

    :param tool_id: identifier of the server-side tool that triggered this call.
    """

    type: Literal["code_execution_20250825"] = "code_execution_20250825"
    tool_id: str


class ServerToolCaller20260120(BaseModel):
    """
    Tool invocation generated by a server-side code execution tool (2026-01-20 version).

    :param tool_id: identifier of the server-side tool that triggered this call.
    """

    type: Literal["code_execution_20260120"] = "code_execution_20260120"
    tool_id: str


Caller = Union[DirectCaller, ServerToolCaller, ServerToolCaller20260120]


# ---------------------------------------------------------------------------
# Source types (used in ImageBlock and DocumentBlock)
# ---------------------------------------------------------------------------


class Base64ImageSource(BaseModel):
    """
    Base64-encoded image data embedded directly in the request.

    :param data: base64-encoded image bytes (without ``data:`` prefix).
    :param media_type: MIME type of the image (``image/jpeg``, ``image/png``,
        ``image/gif``, or ``image/webp``).
    """

    type: Literal["base64"] = "base64"
    data: str
    media_type: Literal["image/jpeg", "image/png", "image/gif", "image/webp"]
    detail: Optional[Literal["auto", "low", "high"]] = None
    max_long_side_pixel: Optional[int] = Field(default=None, ge=1, le=8192)

    @field_validator("data", mode="before")
    @classmethod
    def _canonical_base64(cls, value: object) -> str:
        if not isinstance(value, str):
            raise TypeError("image base64 data must be a string")
        try:
            return normalize_base64_payload(value)
        except ValidationException as exc:
            raise ValueError(exc.message) from exc


class URLImageSource(BaseModel):
    """Image available at a public HTTPS URL with optional MiniMax controls."""
    detail: Optional[Literal["auto", "low", "high"]] = None
    max_long_side_pixel: Optional[int] = Field(default=None, ge=1, le=8192)
    """
    Image available at a public HTTPS URL.

    :param url: publicly accessible image URL (must be HTTPS).
    """

    type: Literal["url"] = "url"
    url: str


class Base64VideoSource(BaseModel):
    type: Literal["base64"] = "base64"
    media_type: Literal[
        "video/mp4",
        "video/mpeg",
        "video/quicktime",
        "video/x-msvideo",
        "video/webm",
    ]
    data: str
    detail: Optional[Literal["auto", "low", "high"]] = None
    fps: Optional[float] = Field(default=None, ge=0.2, le=5)
    max_long_side_pixel: Optional[int] = Field(default=None, ge=1, le=8192)

    @field_validator("data", mode="before")
    @classmethod
    def _canonical_base64_video(cls, value: object) -> str:
        if not isinstance(value, str):
            raise TypeError("video base64 data must be a string")
        try:
            return normalize_base64_payload(value)
        except ValidationException as exc:
            raise ValueError(exc.message) from exc


class URLVideoSource(BaseModel):
    type: Literal["url"] = "url"
    url: str
    detail: Optional[Literal["auto", "low", "high"]] = None
    fps: Optional[float] = Field(default=None, ge=0.2, le=5)
    max_long_side_pixel: Optional[int] = Field(default=None, ge=1, le=8192)


class Base64PDFSource(BaseModel):
    """
    Base64-encoded PDF document embedded directly in the request.

    :param data: base64-encoded PDF bytes.
    :param media_type: MIME type, always ``application/pdf``.
    """

    type: Literal["base64"] = "base64"
    data: str
    media_type: Literal["application/pdf"] = "application/pdf"

    @field_validator("data", mode="before")
    @classmethod
    def _canonical_base64_pdf(cls, value: object) -> str:
        if not isinstance(value, str):
            raise TypeError("document base64 data must be a string")
        try:
            return normalize_base64_payload(value)
        except ValidationException as exc:
            raise ValueError(exc.message) from exc


class URLPDFSource(BaseModel):
    """
    PDF document available at a public HTTPS URL.

    :param url: publicly accessible PDF URL (must be HTTPS).
    """

    type: Literal["url"] = "url"
    url: str


class PlainTextSource(BaseModel):
    """
    Plain text document embedded directly in the request.

    :param data: raw text content.
    :param media_type: MIME type, always ``text/plain``.
    """

    type: Literal["text"] = "text"
    data: str
    media_type: Literal["text/plain"] = "text/plain"


# ---------------------------------------------------------------------------
# ContentBlock union (forward reference resolved via __future__.annotations)
# ---------------------------------------------------------------------------


class TextBlock(BaseModel):
    """
    Plain text content block.

    The most common block type. May include optional ``citations`` referencing
    retrieved documents and an optional ``cache_control`` breakpoint.
    """

    type: Literal["text"] = "text"
    text: str
    cache_control: Optional[CacheControlEphemeral] = None
    citations: Optional[List[TextCitationParam]] = None


class ImageBlock(BaseModel):
    """
    Image content block, either base64-encoded or fetched from a URL.

    Supported formats: JPEG, PNG, GIF, WebP. Image blocks can be referenced
    in ``DocumentBlock`` when the document contains inline images.
    """

    type: Literal["image"] = "image"
    source: Union[Base64ImageSource, URLImageSource]
    cache_control: Optional[CacheControlEphemeral] = None


class VideoBlock(BaseModel):
    type: Literal["video"] = "video"
    source: Union[Base64VideoSource, URLVideoSource]
    cache_control: Optional[CacheControlEphemeral] = None


class ContentBlockSourceContentItem(BaseModel):
    """
    A single content item inside a :class:`ContentBlockSource`.

    Supports a text field with optional image source, cache control, and citations.
    Used for compound document content (e.g., a PDF page containing text and images).
    """

    text: Optional[str] = None
    type: Literal["text"] = "text"
    cache_control: Optional[CacheControlEphemeral] = None
    citations: Optional[List[TextCitationParam]] = None
    source: Optional[Union[Base64ImageSource, URLImageSource]] = None


class ContentBlockSource(BaseModel):
    """
    Content block with nested content items (used inside :class:`DocumentBlock`).

    Allows a document to contain mixed content: plain text, images, citations,
    etc., each as a separate content item within the source.
    """

    type: Literal["content"] = "content"
    content: Union[str, List[ContentBlockSourceContentItem]]


class DocumentBlock(BaseModel):
    """
    Document content block (PDF, plain text, or compound content).

    Supports four source types: base64 PDF, URL PDF, plain text, or compound
    content with nested text/image items. May include citations, a title,
    and a context string passed to the model.
    """

    type: Literal["document"] = "document"
    source: Union[Base64PDFSource, URLPDFSource, PlainTextSource, "ContentBlockSource"]
    cache_control: Optional[CacheControlEphemeral] = None
    citations: Optional[CitationsConfigParam] = None
    context: Optional[str] = None
    title: Optional[str] = None


class ThinkingBlock(BaseModel):
    """
    Extended thinking block (Anthropic models with extended thinking enabled).

    Contains the model's raw thinking trace before it produces a final answer.
    ``signature`` is used by Anthropic to verify thinking integrity on retry.
    The ``cache_control`` ephemeral breakpoint is supported.
    """

    type: Literal["thinking"] = "thinking"
    thinking: str
    signature: Optional[str] = None
    cache_control: Optional[CacheControlEphemeral] = None


class RedactedThinkingBlock(BaseModel):
    """
    Redacted or masked thinking block.

    Appears when Anthropic needs to mask thinking content, e.g., policy
    violations or unsafe output redaction. The ``data`` field contains
    the redacted placeholder text.
    """

    type: Literal["redacted_thinking"] = "redacted_thinking"
    data: str
    cache_control: Optional[CacheControlEphemeral] = None


class ToolUseBlock(BaseModel):
    """
    Tool use request from the model.

    The model requests that a tool be invoked with the given ``input`` arguments.
    ``caller`` indicates whether the call originated directly from the model
    or from a server-side tool. ``cache_control`` ephemeral is supported.
    """

    type: Literal["tool_use"] = "tool_use"
    id: str
    name: str
    input: Dict[str, Any]
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


class ToolResultBlock(BaseModel):
    """
    Tool result block (response to a :class:`ToolUseBlock`).

    Contains the output of the invoked tool. ``content`` may be a string or
    a list of nested content blocks. ``is_error`` signals that the tool
    execution failed. ``cache_control`` ephemeral is supported.
    """

    type: Literal["tool_result"] = "tool_result"
    tool_use_id: str
    content: Optional[Union[str, List["ContentBlock"]]] = None
    is_error: Optional[bool] = False
    cache_control: Optional[CacheControlEphemeral] = None


class ServerToolUseBlock(BaseModel):
    """
    Server-side tool invocation block.

    Represents a tool call that was triggered by a server-side process
    (e.g., web search, web fetch, code execution) rather than directly
    by the model. The ``name`` field indicates which server tool was invoked.
    """

    type: Literal["server_tool_use"] = "server_tool_use"
    id: str
    name: Literal[
        "web_search",
        "web_fetch",
        "code_execution",
        "bash_code_execution",
        "text_editor_code_execution",
        "tool_search_tool_regex",
        "tool_search_tool_bm25",
    ]
    input: Dict[str, Any]
    caller: Optional[Caller] = None
    cache_control: Optional[CacheControlEphemeral] = None


class WebSearchResultBlock(BaseModel):
    """
    Single web search result item, embedded inside :class:`WebSearchToolResultBlock`.

    Contains the encrypted content and metadata of one search result from a
    web search tool invocation.

    :param encrypted_content: encrypted content text for privacy-sensitive results.
    :param title: title of the search result.
    :param url: URL of the search result.
    :param page_age: descriptor for how stale the indexed page is.
    """

    type: Literal["web_search_result"] = "web_search_result"
    encrypted_content: str
    title: str
    url: str
    page_age: Optional[str] = None


class WebSearchToolResultBlock(BaseModel):
    """
    Web search tool result block.

    Contains results from a ``web_search`` server tool invocation.
    ``content`` is either a list of :class:`WebSearchResultBlock` items or
    a string error message. ``caller`` indicates the invoking server tool.
    """

    type: Literal["web_search_tool_result"] = "web_search_tool_result"
    tool_use_id: str
    content: Union[str, List[WebSearchResultBlock]]
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


class WebFetchToolResultBlock(BaseModel):
    """
    Web fetch tool result block (document fetched from a URL).

    Contains a document retrieved by the ``web_fetch`` server tool.
    The document content is wrapped in a :class:`DocumentBlock` or provided
    as a plain string. ``url`` is the source URL and ``retrieved_at`` is an
    ISO 8601 timestamp.
    """

    type: Literal["web_fetch_tool_result"] = "web_fetch_tool_result"
    tool_use_id: str
    content: Union[str, DocumentBlock]
    url: str
    retrieved_at: Optional[str] = None
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


class SearchResultBlock(BaseModel):
    """
    Search result block used as message content.

    Represents a retrieved document or search result included as a message
    content block. ``content`` is a list of text blocks from the document,
    ``source`` and ``title`` describe the result, and ``citations`` enables
    pinpoint citation if supported.
    """

    type: Literal["search_result"] = "search_result"
    content: List[TextBlock]
    source: str
    title: str
    cache_control: Optional[CacheControlEphemeral] = None
    citations: Optional[CitationsConfigParam] = None


# ---------------------------------------------------------------------------
# Code execution result blocks
# ---------------------------------------------------------------------------


class CodeExecutionOutputBlock(BaseModel):
    """
    Single output file from a code execution.

    :param file_id: identifier of the output file produced during execution.
    """

    type: Literal["code_execution_output"] = "code_execution_output"
    file_id: str


class CodeExecutionResultBlock(BaseModel):
    """
    Non-encrypted code execution result block.

    Contains the full stdout/stderr output and return code from a code execution.
    ``content`` lists the output files produced during execution.
    """

    type: Literal["code_execution_result"] = "code_execution_result"
    content: List[CodeExecutionOutputBlock]
    stdout: str
    stderr: str
    return_code: int


class EncryptedCodeExecutionResultBlock(BaseModel):
    """
    Encrypted code execution result block (used in Privacy-Focused Content mode).

    Same as :class:`CodeExecutionResultBlock` but ``stdout`` is encrypted to
    prevent the model from seeing raw output. ``stderr`` and ``return_code``
    remain unencrypted.

    :param encrypted_stdout: encrypted stdout content.
    """

    type: Literal["encrypted_code_execution_result"] = "encrypted_code_execution_result"
    content: List[CodeExecutionOutputBlock]
    encrypted_stdout: str
    return_code: int
    stderr: str


class CodeExecutionToolResultErrorParam(BaseModel):
    """
    Error sub-block inside :class:`CodeExecutionToolResultBlock`.

    Indicates that code execution failed with a known error code.
    """

    type: Literal["code_execution_tool_result_error"] = "code_execution_tool_result_error"
    error_code: Literal[
        "invalid_tool_input", "unavailable", "too_many_requests", "execution_time_exceeded"
    ]


class CodeExecutionToolResultBlock(BaseModel):
    """
    Code execution tool result block.

    The result of a ``code_execution`` server tool invocation.
    ``content`` may be a plain result, an encrypted result, or an error sub-block.
    ``caller`` indicates which server tool produced this result.
    """

    type: Literal["code_execution_tool_result"] = "code_execution_tool_result"
    tool_use_id: str
    content: Union[
        CodeExecutionResultBlock,
        EncryptedCodeExecutionResultBlock,
        CodeExecutionToolResultErrorParam,
    ]
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


# ---------------------------------------------------------------------------
# Bash code execution result blocks
# ---------------------------------------------------------------------------


class BashCodeExecutionOutputBlock(BaseModel):
    """
    Single output file from a bash code execution.

    :param file_id: identifier of the output file produced during bash execution.
    """

    type: Literal["bash_code_execution_output"] = "bash_code_execution_output"
    file_id: str


class BashCodeExecutionResultBlock(BaseModel):
    """
    Bash code execution result block (non-encrypted).

    Contains the stdout/stderr output and return code from a bash script execution.
    ``content`` lists the output files produced during execution.
    """

    type: Literal["bash_code_execution_result"] = "bash_code_execution_result"
    content: List[BashCodeExecutionOutputBlock]
    stdout: str
    stderr: str
    return_code: int


class BashCodeExecutionToolResultErrorParam(BaseModel):
    """
    Error sub-block inside :class:`BashCodeExecutionToolResultBlock`.

    Indicates that bash code execution failed with a known error code.
    """

    type: Literal["bash_code_execution_tool_result_error"] = "bash_code_execution_tool_result_error"
    error_code: Literal[
        "invalid_tool_input",
        "unavailable",
        "too_many_requests",
        "execution_time_exceeded",
        "output_file_too_large",
    ]


class BashCodeExecutionToolResultBlock(BaseModel):
    """
    Bash code execution tool result block.

    The result of a ``bash_code_execution`` server tool invocation.
    ``content`` may be a result or an error sub-block.
    ``caller`` indicates which server tool produced this result.
    """

    type: Literal["bash_code_execution_tool_result"] = "bash_code_execution_tool_result"
    tool_use_id: str
    content: Union[BashCodeExecutionResultBlock, BashCodeExecutionToolResultErrorParam]
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


class ToolSearchToolResultBlock(BaseModel):
    """
    Tool search tool result block.

    The result of a ``tool_search`` server tool invocation, where the model
    searches for an appropriate tool to use. ``content`` may be a string or
    a list of content blocks describing the matched tools.
    """

    type: Literal["tool_search_tool_result"] = "tool_search_tool_result"
    tool_use_id: str
    content: Optional[Union[str, List["ContentBlock"]]] = None
    cache_control: Optional[CacheControlEphemeral] = None
    caller: Optional[Caller] = None


class ContainerUploadBlockParam(BaseModel):
    """
    Container upload block (for batch and processing workflows).

    Used by Anthropic internally for multi-container job submissions.
    ``content`` may contain the job definition or status string.
    """

    type: Literal["container_upload"] = "container_upload"
    id: str
    name: Optional[str] = None
    content: Optional[str] = None
    cache_control: Optional[CacheControlEphemeral] = None


# ---------------------------------------------------------------------------
# Union alias — all 16 block types
# ---------------------------------------------------------------------------

ContentBlock = Union[
    TextBlock,
    ImageBlock,
    VideoBlock,
    DocumentBlock,
    ThinkingBlock,
    RedactedThinkingBlock,
    ToolUseBlock,
    ToolResultBlock,
    ServerToolUseBlock,
    WebSearchToolResultBlock,
    WebFetchToolResultBlock,
    SearchResultBlock,
    CodeExecutionToolResultBlock,
    BashCodeExecutionToolResultBlock,
    ToolSearchToolResultBlock,
    ContainerUploadBlockParam,
]

#: System prompt blocks share the same content block types as message content.
SystemBlock = ContentBlock  # type alias
