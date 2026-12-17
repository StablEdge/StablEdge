"""知识库分块：按 token 预算切、优先落在段落边界、保持行号精确。

## 相对历史实现改了什么

历史实现在上传路由里硬编码"每 50 **行**一块"，并把
`sum(len(line.split()) for line in chunk_lines)` 写进 `token_count` 字段——那是
空格分词的**词数**，对中文更是恒等于行数量级的噪声。于是既没有可配置的分块
粒度，也没有任何一处真的知道一块有多少 token。

现在：预算以 token 为单位（[`count_tokens`]），切分仍在**行**粒度进行。行粒度
是刻意保留的——`ContentChunk.start_line` / `end_line` 要精确（检索结果要显示
行号、`KnowledgeStore.get_file_text` 靠行号拼回全文），token 粒度切会把行号
变成估算值。

## token 计数的现实约束

`tiktoken` 是准的，但它首次使用时要联网下载 BPE 词表；桌面端不能假设有网。
因此 [`count_tokens`] 优先用 tiktoken，拿不到就退到一个明确登记的启发式估算
（CJK 逐字≈1 token，其余按 4 字符≈1 token）。两条路径都会在
[`active_tokenizer`] 里暴露出来，便于设置页/日志说明"当前 token 数是精确值
还是估算值"，而不是假装精确。
"""

from __future__ import annotations

import logging
import re

from app.kb.models import ContentChunk

logger = logging.getLogger(__name__)

#: 单块 token 预算的默认值。512 是检索粒度的常见折中：太小则一段话被切碎、
#: 命中片段缺上下文；太大则 BM25 打分被长文本稀释、命中定位不准。
DEFAULT_CHUNK_TOKENS = 512

#: 相邻块的重叠 token 预算。跨块的句子在两块里都出现一次，避免答案正好落在
#: 切口上被两块各截一半。
DEFAULT_CHUNK_OVERLAP_TOKENS = 64

#: 为了把块尾对齐到段落边界，最多向前回看多少行找空行。给太大会让块显著
#: 小于预算，给太小则几乎总是硬切。
_PARAGRAPH_LOOKBACK_LINES = 12

_TIKTOKEN_ENCODING = "cl100k_base"

_CJK = re.compile(r"[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]")

_encoder = None
_encoder_resolved = False


def _get_encoder():
    """惰性拿 tiktoken 编码器；不可用时返回 `None` 并只告警一次。"""
    global _encoder, _encoder_resolved
    if _encoder_resolved:
        return _encoder
    _encoder_resolved = True
    try:
        import tiktoken

        _encoder = tiktoken.get_encoding(_TIKTOKEN_ENCODING)
    except Exception as e:
        # 覆盖两类情况：没装 tiktoken，以及装了但首次下载词表失败（离线）。
        logger.warning("tiktoken unavailable (%s); knowledge base token counts are estimated", e)
        _encoder = None
    return _encoder


def active_tokenizer() -> str:
    """返回当前生效的 token 计数方式：`"tiktoken:<encoding>"` 或 `"estimate"`。"""
    return f"tiktoken:{_TIKTOKEN_ENCODING}" if _get_encoder() is not None else "estimate"


def _estimate_tokens(text: str) -> int:
    """无 tiktoken 时的启发式估算。

    CJK 字符按 1 token/字（BPE 对中文基本是逐字或更碎），其余字符按
    4 字符/token（OpenAI 对英文的经验值）。**这是估算**，只用于分块预算，
    不用于计费类判断。
    """
    if not text:
        return 0
    cjk = len(_CJK.findall(text))
    rest = len(text) - cjk
    return cjk + (rest + 3) // 4


def count_tokens(text: str) -> int:
    encoder = _get_encoder()
    if encoder is None:
        return _estimate_tokens(text)
    return len(encoder.encode(text, disallowed_special=()))


def _cut_at_paragraph(lines: list[str], start: int, end: int) -> int:
    """把 `[start, end)` 的块尾往前对齐到段落边界，返回新的 `end`。

    只在回看窗口内找空行，且不允许把块缩到只剩 1 行——否则一份"每两行一个
    空行"的文档会被切成大量单行块。找不到就原样返回硬切位置。
    """
    floor = max(start + 1, end - _PARAGRAPH_LOOKBACK_LINES)
    for candidate in range(end - 1, floor - 1, -1):
        if not lines[candidate].strip():
            return candidate + 1
    return end


def chunk_text(
    text: str,
    file_path: str,
    *,
    max_tokens: int = DEFAULT_CHUNK_TOKENS,
    overlap_tokens: int = DEFAULT_CHUNK_OVERLAP_TOKENS,
) -> list[ContentChunk]:
    """把 *text* 切成 [`ContentChunk`] 列表。

    Args:
        text: 已解码的正文。
        file_path: 块归属的知识库路径，进 `chunk_id` 与 `file_path`。
        max_tokens: 单块 token 预算。`<= 0` 视为不分块（整篇一块）。
        overlap_tokens: 相邻块重叠的 token 预算；会被夹到 `max_tokens` 之下，
            否则重叠区不小于块本身会让切分不前进。

    Returns:
        按 `chunk_index` 升序的块列表；空正文返回空列表。

    `chunk_id` 形如 `<file_path>#<chunk_index>`。历史实现用的是
    `<file_path>:<起始行号>`，重新上传同一文件且分块位置变化时会留下永远
    不被覆盖的孤儿 id；换成序号后配合 `KnowledgeStore.replace_chunks` 的
    先删后加，同一路径的块集合每次都是干净的。
    """
    if not text:
        return []

    lines = text.split("\n")
    if max_tokens <= 0:
        return [_make_chunk(file_path, 0, lines, 0)]

    overlap_tokens = max(0, min(overlap_tokens, max_tokens - 1))
    line_tokens = [count_tokens(line) for line in lines]

    chunks: list[ContentChunk] = []
    start = 0
    total = len(lines)

    while start < total:
        used = 0
        end = start
        while end < total:
            nxt = line_tokens[end]
            # 单行就超预算：仍然收下这一行（否则永远前进不了），块会超预算，
            # 这是"不切断行"这个约束的必然代价。
            if used and used + nxt > max_tokens:
                break
            used += nxt
            end += 1

        if end < total:
            end = _cut_at_paragraph(lines, start, end)

        chunks.append(_make_chunk(file_path, len(chunks), lines[start:end], start))

        if end >= total:
            break
        start = _next_start(line_tokens, start, end, overlap_tokens)

    return chunks


def _next_start(line_tokens: list[int], start: int, end: int, overlap_tokens: int) -> int:
    """回退若干行制造重叠，但必须严格前进（`> start`）以保证收敛。"""
    if overlap_tokens <= 0:
        return end
    budget = overlap_tokens
    back = end
    while back > start + 1 and budget - line_tokens[back - 1] >= 0:
        budget -= line_tokens[back - 1]
        back -= 1
    return max(back, start + 1)


def _make_chunk(file_path: str, index: int, body: list[str], start_line: int) -> ContentChunk:
    content = "\n".join(body)
    return ContentChunk(
        chunk_id=f"{file_path}#{index}",
        file_path=file_path,
        chunk_index=index,
        content=content,
        start_line=start_line,
        end_line=start_line + len(body),
        token_count=count_tokens(content),
    )
