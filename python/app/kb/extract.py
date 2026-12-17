"""上传文件 → 纯文本抽取。

## 历史实现的问题

上传路由对**所有**文件一律 `(await file.read()).decode("utf-8", errors="replace")`：

- PDF / Word / 图片等二进制被"成功"入库，内容是一堆替换字符，还会参与检索
  打分——用户看到知识库里有这个文件、搜却永远搜不出内容，且没有任何提示；
- GBK / GB18030 保存的中文文本（Windows 上很常见）整篇变成 `�`，同样静默。

本模块的纪律：**能抽就抽，抽不了就明确拒绝**，绝不把损坏内容写进库。

## 当前支持面

| 类别 | 处理方式 |
| --- | --- |
| 文本 / 代码（[`TEXT_EXTENSIONS`] 白名单）、无扩展名文件 | 依次试 utf-8-sig / utf-8 / gb18030 严格解码 |
| `.pdf` | pypdfium2 抽文本层（与 `pdf_read` 同一后端）；扫描件（无文本层）明确拒绝 |
| `.docx` / `.docm` | 标准库 zip + XML 按文档顺序遍历，**含表格单元格** |
| `.doc` / `.xls` / `.ppt` / `.xlsx` / `.pptx` | 认得出但抽不了，给针对性转换指引（[`_KNOWN_UNSUPPORTED`]） |
"""

from __future__ import annotations

import io
import logging
import os
import re
import zipfile
from xml.etree import ElementTree

logger = logging.getLogger(__name__)

KB_UNSUPPORTED_FILE = "KB_UNSUPPORTED_FILE"

#: 直接按文本解码的扩展名。刻意用白名单而不是"排除已知二进制"——新格式层出
#: 不穷，白名单漏掉的最坏结果是"暂不支持"（可见、可修），黑名单漏掉的最坏
#: 结果是"入库乱码"（不可见）。
TEXT_EXTENSIONS = frozenset(
    {
        ".txt",
        ".md",
        ".markdown",
        ".rst",
        ".log",
        ".csv",
        ".tsv",
        ".json",
        ".jsonl",
        ".yaml",
        ".yml",
        ".toml",
        ".ini",
        ".cfg",
        ".conf",
        ".env",
        ".xml",
        ".html",
        ".htm",
        ".css",
        ".py",
        ".js",
        ".mjs",
        ".cjs",
        ".ts",
        ".tsx",
        ".jsx",
        ".rs",
        ".go",
        ".java",
        ".kt",
        ".c",
        ".h",
        ".cpp",
        ".hpp",
        ".cs",
        ".rb",
        ".php",
        ".swift",
        ".sh",
        ".bash",
        ".zsh",
        ".ps1",
        ".bat",
        ".sql",
        ".graphql",
        ".vue",
        ".svelte",
        ".tex",
        ".srt",
        ".vtt",
    }
)

PDF_EXTENSIONS = frozenset({".pdf"})

#: OOXML 文字处理格式。`.docm` 只是带宏的 `.docx`，正文 XML 结构完全相同。
DOCX_EXTENSIONS = frozenset({".docx", ".docm"})

#: 认得出但确实抽不了的格式 → 针对性指引。比"unsupported file type '.doc'"
#: 有用得多：用户拿到的是"该怎么办"，而不是"不行"。
_KNOWN_UNSUPPORTED = {
    ".doc": "legacy Word binary format; re-save as .docx and upload again",
    ".xls": "legacy Excel binary format; re-save as .xlsx (spreadsheet import is not implemented yet)",
    ".ppt": "legacy PowerPoint binary format; re-save as .pptx (slide import is not implemented yet)",
    ".xlsx": "spreadsheet import is not implemented yet; export the sheet as .csv and upload that",
    ".pptx": "slide import is not implemented yet; export the deck as .pdf and upload that",
}

#: 按顺序尝试的文本编码。`utf-8-sig` 在前是为了顺手吃掉 BOM；`gb18030` 覆盖
#: GBK / GB2312（是它们的超集），照顾 Windows 中文环境导出的文本。
#: **不含** latin-1 之类"永不失败"的编码——那等于放弃检测，任何二进制都能
#: "解码成功"变成乱码。
_TEXT_ENCODINGS = ("utf-8-sig", "utf-8", "gb18030")

#: 判定二进制的嗅探窗口。NUL 字节在合法文本里不出现，是最可靠的单一信号。
_SNIFF_BYTES = 8192


class KBUnsupportedFileError(ValueError):
    """文件无法被抽成文本（不支持的格式 / 二进制 / 编码无法识别）。"""

    code = KB_UNSUPPORTED_FILE

    def __init__(self, filename: str, reason: str) -> None:
        self.filename = filename
        self.reason = reason
        super().__init__(f"{KB_UNSUPPORTED_FILE}: cannot extract text from '{filename}' — {reason}")


def looks_binary(raw: bytes) -> bool:
    return b"\x00" in raw[:_SNIFF_BYTES]


def decode_text(raw: bytes, filename: str) -> str:
    """按 [`_TEXT_ENCODINGS`] 依次严格解码；全失败则拒绝。"""
    if looks_binary(raw):
        raise KBUnsupportedFileError(filename, "content looks binary (contains NUL bytes)")
    for encoding in _TEXT_ENCODINGS:
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise KBUnsupportedFileError(filename, f"not decodable as any of {', '.join(_TEXT_ENCODINGS)}")


def extract_pdf(raw: bytes, filename: str) -> str:
    """用 pypdfium2 抽 PDF 文本（经 `app.tools.pdf_backend`，与 `pdf_read` 同一后端）。

    与 `kb_routes` 对 lancedb 的处理同纪律：依赖缺失要变成可读的拒绝原因，
    而不是请求期未捕获的 ImportError。扫描版 PDF（纯图片、无文本层）会抽出
    空串，这里也当成"不支持"明确拒绝——入库一个空文件对用户毫无价值，且会
    让他以为内容已经可检索。
    """
    from app.tools.pdf_backend import PdfBackendMissingError, iter_pages, open_pdf, page_text

    try:
        with open_pdf(raw) as doc:
            pages = [page_text(page) for _, page in iter_pages(doc, list(range(len(doc))))]
    except PdfBackendMissingError as e:
        raise KBUnsupportedFileError(filename, f"PDF support requires pypdfium2 ({e})") from e
    except Exception as e:
        raise KBUnsupportedFileError(filename, f"PDF could not be parsed ({e})") from e

    text = "\n\n".join(p for p in pages if p and p.strip())
    if not text.strip():
        raise KBUnsupportedFileError(filename, "PDF contains no extractable text layer (scanned image?)")
    return text


#: WordprocessingML 主命名空间。`w:` 前缀在文件里是可变的（取决于生成器），
#: 所以下面一律按 `{namespace}localname` 的展开形式比对，不依赖前缀字面量。
_W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

_DOCX_BODY_PART = "word/document.xml"

#: 制表符两侧的空白一律收掉，让表格行成为干净的 TSV。
_WS_AROUND_TAB = re.compile(r"[ \t]*\t[ \t]*")


def _local_name(tag: str) -> str:
    """`{ns}p` → `p`。非本命名空间的元素返回空串，直接跳过其语义处理。"""
    if not tag.startswith("{"):
        return tag
    namespace, _, local = tag[1:].partition("}")
    return local if namespace == _W_NS else ""


def _docx_body_text(root: ElementTree.Element) -> str:
    """按**文档顺序**遍历 WordprocessingML 正文，拼出纯文本。

    刻意不用 `python-docx`：一是它没有登记在 `requirements.txt`（开发机上有，
    是 Anaconda base 环境的传递依赖，干净的 PyInstaller 打包里没有）；二是它的
    `Document.paragraphs` **不含表格单元格里的段落**，而合同 / 报表类 docx 的
    关键信息经常整块躺在表格里——那会变成"入库成功但搜不到"的静默丢内容，
    正是本模块要消灭的一类问题。按文档顺序递归遍历天然把表格文字一起收进来。

    格式约定：段落 → 换行；单元格之间 → 制表符；表格行 → 换行。于是表格在
    纯文本里长得像 TSV，既可读也便于 BM25 命中。单元格**内部**的段落用空格而
    非换行分隔，否则一行表格会被拆成多行、破坏行列对应关系。
    """
    parts: list[str] = []

    def walk(element: ElementTree.Element, in_cell: bool) -> None:
        tag = _local_name(element.tag)

        if tag == "t":
            parts.append(element.text or "")
            return
        if tag == "tab":
            parts.append("\t")
            return
        if tag in ("br", "cr"):
            parts.append("\n")
            return
        if tag in ("delText", "instrText"):
            # `delText`：修订模式里被删掉的文字，不是当前正文。
            # `instrText`：域代码（PAGE / HYPERLINK / TOC 之类），是指令不是内容。
            return

        child_in_cell = in_cell or tag == "tc"
        for child in element:
            walk(child, child_in_cell)

        if tag == "p":
            parts.append(" " if in_cell else "\n")
        elif tag == "tc":
            parts.append("\t")
        elif tag == "tr":
            parts.append("\n")

    walk(root, False)
    return "".join(parts)


def extract_docx(raw: bytes, filename: str) -> str:
    """抽取 `.docx` / `.docm` 正文（含表格）。

    只读 `word/document.xml`：页眉页脚会在每一页重复，作为检索内容是噪声；
    批注与脚注同理，需要时再单独开。

    Raises:
        KBUnsupportedFileError: 不是合法 OOXML 包（含受密码保护的文档——那实际是
            OLE 容器而非 zip）、缺正文部件、XML 损坏，或抽出来没有任何文字。
    """
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            body = archive.read(_DOCX_BODY_PART)
    except KeyError as e:
        raise KBUnsupportedFileError(filename, f"not a Word document: missing {_DOCX_BODY_PART} ({e})") from e
    except zipfile.BadZipFile as e:
        # 加密的 docx 在这里落地：它是 OLE 容器，压根不是 zip。
        raise KBUnsupportedFileError(
            filename, f"not a readable .docx package (corrupt or password-protected: {e})"
        ) from e

    try:
        root = ElementTree.fromstring(body)
    except ElementTree.ParseError as e:
        raise KBUnsupportedFileError(filename, f"document.xml could not be parsed ({e})") from e

    text = _docx_body_text(root)
    # 收尾清理：单元格内的段落分隔空格会紧贴单元格边界的制表符（`项目 \t金额`），
    # 空段落还会留下大量只含空白的行——直接入库等于把分块预算花在空白上。
    cleaned = "\n".join(_WS_AROUND_TAB.sub("\t", line).strip() for line in text.split("\n"))
    while "\n\n\n" in cleaned:
        cleaned = cleaned.replace("\n\n\n", "\n\n")
    cleaned = cleaned.strip()

    if not cleaned:
        raise KBUnsupportedFileError(filename, "document contains no extractable text (empty or image-only)")
    return cleaned


def extract_text(filename: str, raw: bytes) -> str:
    """把上传内容抽成纯文本。

    Raises:
        KBUnsupportedFileError: 扩展名不在白名单、内容是二进制、编码无法
            识别，或 PDF 无文本层 / 解析失败。
    """
    if not raw:
        raise KBUnsupportedFileError(filename or "unknown", "file is empty")

    ext = os.path.splitext(filename or "")[1].lower()
    if ext in PDF_EXTENSIONS:
        return extract_pdf(raw, filename)
    if ext in DOCX_EXTENSIONS:
        return extract_docx(raw, filename)
    if ext in TEXT_EXTENSIONS:
        return decode_text(raw, filename)

    # 无扩展名的文件（LICENSE / Makefile / Dockerfile 之类）按内容嗅探决定，
    # 不因为"没后缀"就一票否决。
    if not ext:
        return decode_text(raw, filename)

    if (hint := _KNOWN_UNSUPPORTED.get(ext)) is not None:
        raise KBUnsupportedFileError(filename, hint)

    raise KBUnsupportedFileError(filename, f"unsupported file type '{ext}'")
