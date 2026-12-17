"""document.xml 片段构造：段落、run、表格、修订、批注锚点。只拼字符串，不做校验。"""

from xml.sax.saxutils import escape

REV_DATE = "2026-11-10T09:30:00Z"
_rev_id = [100]


def next_id() -> int:
    _rev_id[0] += 1
    return _rev_id[0]


def rpr(**k) -> str:
    out = []
    if k.get("style"):
        out.append(f'<w:rStyle w:val="{k["style"]}"/>')
    fonts = {a: k.get(a) for a in ("ascii", "hAnsi", "eastAsia")}
    if k.get("latin"):
        fonts["ascii"] = fonts["hAnsi"] = k["latin"]
    if any(fonts.values()):
        attrs = "".join(f' w:{a}="{v}"' for a, v in fonts.items() if v)
        out.append(f"<w:rFonts{attrs}/>")
    for flag in ("b", "i"):
        if k.get(flag):
            out.append(f"<w:{flag}/>")
    if k.get("color"):
        out.append(f'<w:color w:val="{k["color"]}"/>')
    for tag in ("spacing", "w", "kern", "position"):
        if k.get(tag) is not None:
            out.append(f'<w:{tag} w:val="{k[tag]}"/>')
    if k.get("sz"):
        out.append(f'<w:sz w:val="{k["sz"]}"/><w:szCs w:val="{k["sz"]}"/>')
    if k.get("u"):
        out.append('<w:u w:val="single"/>')
    if k.get("vert"):
        out.append(f'<w:vertAlign w:val="{k["vert"]}"/>')
    if k.get("rprchange"):
        out.append(
            f'<w:rPrChange w:id="{next_id()}" w:author="{k["rprchange"]}" w:date="{REV_DATE}"><w:rPr/></w:rPrChange>'
        )
    return f"<w:rPr>{''.join(out)}</w:rPr>" if out else ""


def text_xml(text: str, deleted: bool = False) -> str:
    if "\n" in text:  # w:br（文字换行）；不含 \n 的文字输出与以前逐字相同
        return "<w:br/>".join(text_xml(line, deleted) for line in text.split("\n"))
    tag = "w:delText" if deleted else "w:t"
    parts = []
    for i, chunk in enumerate(text.split("\t")):
        if i:
            parts.append("<w:tab/>")
        if chunk:
            parts.append(f'<{tag} xml:space="preserve">{escape(chunk)}</{tag}>')
    return "".join(parts)


def r(text: str, deleted: bool = False, **k) -> str:
    return f"<w:r>{rpr(**k)}{text_xml(text, deleted)}</w:r>"


def page_break() -> str:
    return '<w:r><w:br w:type="page"/></w:r>'


def field(code: str, result: str = "1", **k) -> str:
    p = rpr(**k)
    return (
        f'<w:r>{p}<w:fldChar w:fldCharType="begin"/></w:r>'
        f'<w:r>{p}<w:instrText xml:space="preserve"> {code} </w:instrText></w:r>'
        f'<w:r>{p}<w:fldChar w:fldCharType="separate"/></w:r>'
        f"<w:r>{p}<w:t>{result}</w:t></w:r>"
        f'<w:r>{p}<w:fldChar w:fldCharType="end"/></w:r>'
    )


def ins(content: str, author: str = "张伟") -> str:
    return f'<w:ins w:id="{next_id()}" w:author="{author}" w:date="{REV_DATE}">{content}</w:ins>'


def dele(text: str, author: str = "李娜", **k) -> str:
    return f'<w:del w:id="{next_id()}" w:author="{author}" w:date="{REV_DATE}">{r(text, True, **k)}</w:del>'


def move(text: str, name: str, to: bool, author: str = "张伟") -> str:
    kind = "moveTo" if to else "moveFrom"
    rid = next_id()
    body = r(text, deleted=not to)
    return (
        f'<w:{kind}RangeStart w:id="{rid}" w:author="{author}" w:date="{REV_DATE}" w:name="{name}"/>'
        f'<w:{kind} w:id="{next_id()}" w:author="{author}" w:date="{REV_DATE}">{body}</w:{kind}>'
        f'<w:{kind}RangeEnd w:id="{rid}"/>'
    )


def comment_wrap(cid: int, content: str) -> str:
    return (
        f'<w:commentRangeStart w:id="{cid}"/>{content}<w:commentRangeEnd w:id="{cid}"/>'
        f'<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="{cid}"/></w:r>'
    )


_PPR_SIMPLE = ("keepNext", "keepLines", "pageBreakBefore", "contextualSpacing")


def ppr(**k) -> str:
    out = []
    if k.get("style"):
        out.append(f'<w:pStyle w:val="{k["style"]}"/>')
    for tag in _PPR_SIMPLE:
        if k.get(tag):
            out.append(f"<w:{tag}/>")
    out.append(k.get("raw_frame", ""))  # framePr（schema 顺序在 pageBreakBefore 之后）
    if k.get("widow") is not None:
        out.append(f'<w:widowControl w:val="{1 if k["widow"] else 0}"/>')
    if k.get("num"):
        num_id, lvl = k["num"]
        out.append(f'<w:numPr><w:ilvl w:val="{lvl}"/><w:numId w:val="{num_id}"/></w:numPr>')
    out.append(k.get("raw_border", ""))  # pBdr / shd（schema 顺序在 numPr 之后）
    if k.get("tabs"):
        stops = "".join(
            f'<w:tab w:val="{t[0]}" w:pos="{t[1]}"' + (f' w:leader="{t[2]}"' if len(t) > 2 else "") + "/>" for t in k["tabs"]
        )
        out.append(f"<w:tabs>{stops}</w:tabs>")
    out.append(k.get("raw_text", ""))  # kinsoku / overflowPunct / topLinePunct / autoSpaceDE / autoSpaceDN
    if k.get("snap") is False:
        out.append('<w:snapToGrid w:val="0"/>')
    sp = {a: k.get(a) for a in ("before", "beforeLines", "after", "afterLines", "line", "lineRule")}
    if k.get("beforeAuto"):
        sp["beforeAutospacing"] = 1
    for key in ("beforeAutospacing", "afterAutospacing"):  # 显式 0 / 1（y33）
        if k.get(key) is not None:
            sp[key] = k[key]
    if any(v is not None for v in sp.values()):
        out.append("<w:spacing" + "".join(f' w:{a}="{v}"' for a, v in sp.items() if v is not None) + "/>")
    ind = {a: k.get(a) for a in ("left", "leftChars", "right", "firstLine", "firstLineChars", "hanging", "hangingChars")}
    if any(v is not None for v in ind.values()):
        out.append("<w:ind" + "".join(f' w:{a}="{v}"' for a, v in ind.items() if v is not None) + "/>")
    if k.get("jc"):
        out.append(f'<w:jc w:val="{k["jc"]}"/>')
    out.append(k.get("raw_after", ""))  # textAlignment 等
    mark = k.get("mark", "")
    if mark or k.get("mark_del"):
        rev = f'<w:del w:id="{next_id()}" w:author="{k["mark_del"]}" w:date="{REV_DATE}"/>' if k.get("mark_del") else ""
        out.append(f"<w:rPr>{rev}{mark}</w:rPr>")
    if k.get("sect"):
        out.append(k["sect"])
    body = "".join(out)
    return f"<w:pPr>{body}</w:pPr>" if body else ""


def p(content: str | list[str] = "", **k) -> str:
    body = content if isinstance(content, str) else "".join(content)
    if body and not body.startswith("<"):
        body = r(body, **{a: k[a] for a in ("ascii", "eastAsia", "latin", "sz", "b") if a in k})
    return f"<w:p>{ppr(**k)}{body}</w:p>"


def cell(content: str, width: int, span: int = 1, vmerge: str | None = None, shade: str | None = None) -> str:
    pr = f'<w:tcW w:w="{width}" w:type="dxa"/>'
    if span > 1:
        pr += f'<w:gridSpan w:val="{span}"/>'
    if vmerge:
        pr += '<w:vMerge w:val="restart"/>' if vmerge == "restart" else "<w:vMerge/>"
    if shade:
        pr += f'<w:shd w:val="clear" w:color="auto" w:fill="{shade}"/>'
    paras = content if content.startswith("<w:p") else p(content)
    return f"<w:tc><w:tcPr>{pr}</w:tcPr>{paras}</w:tc>"


def row(cells: list[str], height: int | None = None, rule: str = "atLeast", header: bool = False, deleted: str | None = None) -> str:
    pr = ""
    if header:
        pr += "<w:tblHeader/>"
    if height:
        pr += f'<w:trHeight w:val="{height}" w:hRule="{rule}"/>'
    if deleted:
        pr += f'<w:del w:id="{next_id()}" w:author="{deleted}" w:date="{REV_DATE}"/>'
    return f"<w:tr>{f'<w:trPr>{pr}</w:trPr>' if pr else ''}{''.join(cells)}</w:tr>"


def table(rows: list[str], widths: list[int]) -> str:
    grid = "".join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    pr = (
        '<w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/>'
        '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
    )
    return f"<w:tbl>{pr}<w:tblGrid>{grid}</w:tblGrid>{''.join(rows)}</w:tbl>"
