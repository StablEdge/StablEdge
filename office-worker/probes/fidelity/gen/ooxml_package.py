"""最小 docx 打包：样式、设置、编号、批注、页眉页脚。默认值模仿 Word 中文版新建文档。"""

import zipfile
from xml.sax.saxutils import escape

from ooxml_body import REV_DATE

NS = (
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" '
    'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" '
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14 w15"'
)
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CT_MAIN = "application/vnd.openxmlformats-officedocument.wordprocessingml"


def sect(
    w=11906, h=16838, top=1440, bottom=1440, left=1800, right=1800, grid="lines", pitch=312,
    char_space=None, cols=1, orient=None, header=False, page_fmt=None, last=True,
    header_dist=851, footer_dist=992, refs=None, title_pg=False, break_type=None,
) -> str:
    """refs：自己写的 headerReference / footerReference（多个部件时用，见 write_docx 的 extra_parts）。
    break_type：本节怎么开始（w:type：continuous / nextPage …）；不写时按 last（非末节写 nextPage）。"""
    orient_attr = f' w:orient="{orient}"' if orient else ""
    if refs is None:
        refs = '<w:headerReference w:type="default" r:id="rIdH1"/><w:footerReference w:type="default" r:id="rIdF1"/>' if header else ""
    title = "<w:titlePg/>" if title_pg else ""
    grid_attrs = f' w:type="{grid}"' if grid else ""
    grid_attrs += f' w:linePitch="{pitch}"'
    if char_space is not None:
        grid_attrs += f' w:charSpace="{char_space}"'
    cols_xml = f'<w:cols w:num="{cols}" w:space="425"/>' if cols > 1 else '<w:cols w:space="425"/>'
    pg = f"<w:pgNumType {page_fmt}/>" if page_fmt else ""
    xml = (
        f'<w:sectPr>{refs}<w:pgSz w:w="{w}" w:h="{h}"{orient_attr}/>'
        f'<w:pgMar w:top="{top}" w:right="{right}" w:bottom="{bottom}" w:left="{left}" w:header="{header_dist}" w:footer="{footer_dist}" w:gutter="0"/>'
        f"{pg}{cols_xml}{title}<w:docGrid{grid_attrs}/></w:sectPr>"
    )
    if break_type is None:
        break_type = None if last else "nextPage"
    return xml.replace("<w:sectPr>", f'<w:sectPr><w:type w:val="{break_type}"/>', 1) if break_type else xml


def styles_xml(ea="宋体", latin="Times New Roman", sz=21, normal_ppr='<w:widowControl w:val="0"/><w:jc w:val="both"/>', default_ppr="") -> str:
    heading = []
    for lvl, size in ((1, 32), (2, 30), (3, 28)):
        heading.append(
            f'<w:style w:type="paragraph" w:styleId="Heading{lvl}"><w:name w:val="heading {lvl}"/><w:basedOn w:val="Normal"/>'
            f'<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="340" w:after="330" w:line="578" w:lineRule="auto"/>'
            f'<w:outlineLvl w:val="{lvl - 1}"/></w:pPr><w:rPr><w:b/><w:kern w:val="44"/><w:sz w:val="{size}"/></w:rPr></w:style>'
        )
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles {NS}>'
        f'<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{ea}" w:cs="Times New Roman"/>'
        f'<w:kern w:val="2"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>'
        f"<w:pPrDefault><w:pPr>{default_ppr}</w:pPr></w:pPrDefault></w:docDefaults>"
        f'<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr>{normal_ppr}</w:pPr></w:style>'
        + "".join(heading)
        + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>'
        '<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:rPr><w:sz w:val="21"/></w:rPr></w:style>'
        '<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="left"/></w:pPr></w:style>'
        '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>'
        '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
        '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>'
        + "".join(f'<w:{s} w:val="single" w:sz="4" w:space="0" w:color="auto"/>' for s in ("top", "left", "bottom", "right", "insideH", "insideV"))
        + "</w:tblBorders></w:tblPr></w:style></w:styles>"
    )


def settings_xml(extra: str = "") -> str:
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings {NS}>'
        '<w:zoom w:percent="100"/><w:bordersDoNotSurroundHeader/><w:bordersDoNotSurroundFooter/>'
        '<w:defaultTabStop w:val="420"/><w:drawingGridVerticalSpacing w:val="156"/>'
        '<w:displayHorizontalDrawingGridEvery w:val="0"/><w:displayVerticalDrawingGridEvery w:val="2"/>'
        f'<w:characterSpacingControl w:val="compressPunctuation"/>{extra}'
        '<w:compat><w:spaceForUL/><w:balanceSingleByteDoubleByteWidth/><w:doNotLeaveBackslashAlone/><w:ulTrailSpace/>'
        '<w:doNotExpandShiftReturn/><w:adjustLineHeightInTable/><w:useFELayout/>'
        '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>'
        "</w:compat></w:settings>"
    )


NUMBERING = (
    f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering {NS}>'
    '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>'
    '<w:pPr><w:ind w:left="420" w:hanging="420"/></w:pPr></w:lvl>'
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/><w:lvlJc w:val="left"/>'
    '<w:pPr><w:ind w:left="840" w:hanging="420"/></w:pPr></w:lvl></w:abstractNum>'
    '<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="%1、"/><w:lvlJc w:val="left"/>'
    '<w:pPr><w:ind w:left="432" w:hanging="432"/></w:pPr></w:lvl></w:abstractNum>'
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
)


def comments_parts(comments: list[dict]) -> tuple[str, str]:
    """comments: {id, author, text, parent(id)?, done?}；返回 comments.xml 与 commentsExtended.xml。"""
    body, ext = [], []
    for c in comments:
        para_id = f"{0x10000000 + c['id']:08X}"
        lines = c["text"].split("\n")
        ids = [para_id if i == len(lines) - 1 else f"{0x20000000 + c['id'] * 16 + i:08X}" for i in range(len(lines))]
        paras = "".join(
            f'<w:p w14:paraId="{ids[i]}">'
            f'<w:pPr><w:pStyle w:val="CommentText"/></w:pPr>'
            + ('<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>' if i == 0 else "")
            + f'<w:r><w:t xml:space="preserve">{escape(line)}</w:t></w:r></w:p>'
            for i, line in enumerate(lines)
        )
        body.append(f'<w:comment w:id="{c["id"]}" w:author="{c["author"]}" w:date="{REV_DATE}" w:initials="{c["author"][0]}">{paras}</w:comment>')
        parent = f' w15:paraIdParent="{0x10000000 + c["parent"]:08X}"' if c.get("parent") is not None else ""
        ext.append(f'<w15:commentEx w15:paraId="{para_id}"{parent} w15:done="{1 if c.get("done") else 0}"/>')
    return (
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments {NS}>{"".join(body)}</w:comments>',
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx {NS}>{"".join(ext)}</w15:commentsEx>',
    )


FOOTNOTE_FIRST_ID = 2  # 0 / 1 是分隔线


def _content_type(kind: str) -> str:
    if kind == "theme":
        return "application/vnd.openxmlformats-officedocument.theme+xml"
    if kind == "document.main":
        return "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
    return f"{CT_MAIN}.{kind}+xml"


def write_docx(path: str, body: str, final_sect: str, styles: str | None = None, settings: str | None = None,
               comments: list[dict] | None = None, header_xml: str | None = None, footer_xml: str | None = None,
               numbering: str | None = None, theme: str | None = None,
               extra_parts: dict[str, tuple[str, str]] | None = None, footnotes: list[str] | None = None) -> None:
    """extra_parts：{关系 id: ("header" | "footer", 部件内的 XML)}，写成 word/<kind>N.xml（N 从 2 起）。
    footnotes：各脚注的内容（段落 XML），编号从 FOOTNOTE_FIRST_ID 起，正文用 w:footnoteReference 引用。"""
    parts = {
        "word/document.xml": f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {NS}><w:body>{body}{final_sect}</w:body></w:document>',
        "word/styles.xml": styles or styles_xml(),
        "word/settings.xml": settings or settings_xml(),
        "word/numbering.xml": numbering or NUMBERING,
    }
    rels = [("rIdS", "styles", "styles.xml"), ("rIdSet", "settings", "settings.xml"), ("rIdN", "numbering", "numbering.xml")]
    types = {"document.xml": "document.main", "styles.xml": "styles", "settings.xml": "settings", "numbering.xml": "numbering"}
    if theme:
        parts["word/theme/theme1.xml"] = theme
        rels.append(("rIdT", "theme", "theme/theme1.xml"))
        types["theme/theme1.xml"] = "theme"
    if comments:
        parts["word/comments.xml"], parts["word/commentsExtended.xml"] = comments_parts(comments)
        rels += [("rIdC", "comments", "comments.xml"), ("rIdCE", "http://schemas.microsoft.com/office/2011/relationships/commentsExtended", "commentsExtended.xml")]
        types["comments.xml"] = "comments"
        types["commentsExtended.xml"] = "commentsExtended"
    if footnotes:
        seps = "".join(
            f'<w:footnote w:type="{kind}" w:id="{i}"><w:p><w:r><w:{kind}/></w:r></w:p></w:footnote>'
            for i, kind in enumerate(("separator", "continuationSeparator"))
        )
        notes = "".join(f'<w:footnote w:id="{FOOTNOTE_FIRST_ID + i}">{xml}</w:footnote>' for i, xml in enumerate(footnotes))
        parts["word/footnotes.xml"] = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes {NS}>{seps}{notes}</w:footnotes>'
        rels.append(("rIdFn", "footnotes", "footnotes.xml"))
        types["footnotes.xml"] = "footnotes"
    for rid, name, xml in (("rIdH1", "header", header_xml), ("rIdF1", "footer", footer_xml)):
        if xml:
            parts[f"word/{name}1.xml"] = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{"hdr" if name == "header" else "ftr"} {NS}>{xml}</w:{"hdr" if name == "header" else "ftr"}>'
            rels.append((rid, name, f"{name}1.xml"))
            types[f"{name}1.xml"] = name
    for index, (rid, (name, xml)) in enumerate((extra_parts or {}).items(), start=2):
        root = "hdr" if name == "header" else "ftr"
        parts[f"word/{name}{index}.xml"] = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{root} {NS}>{xml}</w:{root}>'
        rels.append((rid, name, f"{name}{index}.xml"))
        types[f"{name}{index}.xml"] = name
    rel_xml = "".join(
        f'<Relationship Id="{rid}" Type="{t if t.startswith("http") else f"{REL}/{t}"}" Target="{target}"/>' for rid, t, target in rels
    )
    overrides = "".join(
        f'<Override PartName="/word/{name}" ContentType="{_content_type(kind)}"/>'
        for name, kind in types.items()
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
                   f"{overrides}</Types>")
        z.writestr("_rels/.rels", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/_rels/document.xml.rels", f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rel_xml}</Relationships>')
        for name, xml in parts.items():
            z.writestr(name, xml)
