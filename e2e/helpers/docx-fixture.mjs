/**
 * docx 夹具生成：用 JSZip 拼出 Word / WPS 能直接打开的完整包（内容类型、关系、样式、批注部件、页脚）。
 *
 * 纯 Node 模块，不依赖 WebDriver：端到端用例（specs/office-docx-review.spec.mjs）和 office-worker 的
 * 大文档用例（office-worker/docx-review-large.test.mjs）共用同一份生成逻辑，两边量到的是同一个文件。
 * 正文一律 ASCII：WebDriver 逐键输入非 ASCII 不稳定，断言也只需要认字。
 */
import JSZip from "jszip";

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R_NS = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const W14_NS = 'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const W15_NS = 'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const W16CID_NS = 'xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"';
const OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WML_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";

export const DOCX_FIXTURE_DATE = "2026-02-01T10:00:00Z";
export const DOCUMENT_PART = "word/document.xml";
export const COMMENTS_PART = "word/comments.xml";
export const COMMENTS_EXTENDED_PART = "word/commentsExtended.xml";

/** A4 纵向，四边 1 英寸。 */
const PAGE_SETUP =
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>';
const FOOTER_REL_ID = "rIdFooter1";

const STYLES = `${XML_DECL}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`;

function escapeXml(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function revisionAttrs(id, author) {
  return `w:id="${id}" w:author="${escapeXml(author)}" w:date="${DOCX_FIXTURE_DATE}"`;
}

export function run(text) {
  return `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

export function paragraph(inner, pPr = "") {
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
}

export function insertion(id, author, text) {
  return `<w:ins ${revisionAttrs(id, author)}>${run(text)}</w:ins>`;
}

export function deletion(id, author, text) {
  return `<w:del ${revisionAttrs(id, author)}><w:r><w:delText xml:space="preserve">${escapeXml(text)}</w:delText></w:r></w:del>`;
}

/** 批注锚点：ids 里第一个是批注，其余是它的回复（回复与批注锚在同一段文字上）。 */
export function commented(ids, inner) {
  const starts = ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join("");
  const ends = ids.map((id) => `<w:commentRangeEnd w:id="${id}"/>`).join("");
  const refs = ids.map((id) => `<w:r><w:commentReference w:id="${id}"/></w:r>`).join("");
  return `${starts}${inner}${ends}${refs}`;
}

/** 批注在 commentsExtended 里用的段落标识：8 位十六进制，小于 0x80000000。 */
function paraIdOf(commentId, base = 0x10000000) {
  return (base + Number(commentId)).toString(16).toUpperCase().padStart(8, "0");
}

function commentsParts(comments) {
  const byId = new Map(comments.map((item) => [item.id, item]));
  const comment = (item) =>
    `<w:comment w:id="${item.id}" w:author="${escapeXml(item.author)}" w:date="${DOCX_FIXTURE_DATE}" w:initials="${escapeXml(item.author.slice(0, 1))}"><w:p w14:paraId="${paraIdOf(item.id)}"><w:r><w:annotationRef/></w:r>${run(item.text)}</w:p></w:comment>`;
  const extended = (item) => {
    const parent = item.parentId === undefined ? null : byId.get(item.parentId);
    if (item.parentId !== undefined && !parent) {
      throw new Error(`批注 ${item.id} 的上级 ${item.parentId} 不在夹具里`);
    }
    const parentAttr = parent ? ` w15:paraIdParent="${paraIdOf(parent.id)}"` : "";
    return `<w15:commentEx w15:paraId="${paraIdOf(item.id)}"${parentAttr} w15:done="${item.done ? 1 : 0}"/>`;
  };
  const durable = (item) =>
    `<w16cid:commentId w16cid:paraId="${paraIdOf(item.id)}" w16cid:durableId="${paraIdOf(item.id, 0x20000000)}"/>`;
  return [
    {
      path: COMMENTS_PART,
      xml: `${XML_DECL}<w:comments ${W_NS} ${W14_NS}>${comments.map(comment).join("")}</w:comments>`,
      contentType: `${WML_TYPE}.comments+xml`,
      relType: `${OFFICE_REL}/comments`,
    },
    {
      path: COMMENTS_EXTENDED_PART,
      xml: `${XML_DECL}<w15:commentsEx ${W15_NS}>${comments.map(extended).join("")}</w15:commentsEx>`,
      contentType: `${WML_TYPE}.commentsExtended+xml`,
      relType: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    },
    {
      path: "word/commentsIds.xml",
      xml: `${XML_DECL}<w16cid:commentsIds ${W16CID_NS}>${comments.map(durable).join("")}</w16cid:commentsIds>`,
      contentType: `${WML_TYPE}.commentsIds+xml`,
      relType: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
    },
  ];
}

/** 页脚：居中的「<前缀><页码>」，页码是 PAGE 域（缓存值写 1）。 */
function footerPart(prefix) {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("1")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  return {
    path: "word/footer1.xml",
    xml: `${XML_DECL}<w:ftr ${W_NS} ${R_NS}>${paragraph(run(prefix) + field, '<w:jc w:val="center"/>')}</w:ftr>`,
    contentType: `${WML_TYPE}.footer+xml`,
    relType: `${OFFICE_REL}/footer`,
    relId: FOOTER_REL_ID,
  };
}

/**
 * spec → docx 文件内容（Buffer）。
 * spec.body：w:body 里的段落 XML；spec.comments：[{ id, author, text, parentId?, done? }]；
 * spec.footerPrefix：给了就带一个页脚，内容是「前缀 + 页码」。
 */
export async function buildDocxPackage({ body, comments = [], footerPrefix = null }) {
  const parts = [
    {
      path: "word/styles.xml",
      xml: STYLES,
      contentType: `${WML_TYPE}.styles+xml`,
      relType: `${OFFICE_REL}/styles`,
    },
    ...(comments.length > 0 ? commentsParts(comments) : []),
    ...(footerPrefix === null ? [] : [footerPart(footerPrefix)]),
  ];
  const footerRef =
    footerPrefix === null ? "" : `<w:footerReference w:type="default" r:id="${FOOTER_REL_ID}"/>`;
  const overrides = parts
    .map((part) => `<Override PartName="/${part.path}" ContentType="${part.contentType}"/>`)
    .join("");
  const relationships = parts
    .map((part, index) => {
      const id = part.relId ?? `rId${index + 1}`;
      const target = part.path.replace("word/", "");
      return `<Relationship Id="${id}" Type="${part.relType}" Target="${target}"/>`;
    })
    .join("");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${DOCUMENT_PART}" ContentType="${WML_TYPE}.document.main+xml"/>${overrides}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="${DOCUMENT_PART}"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`,
  );
  zip.file(
    DOCUMENT_PART,
    `${XML_DECL}<w:document ${W_NS} ${R_NS} ${W14_NS} ${W15_NS}><w:body>${body}<w:sectPr>${footerRef}${PAGE_SETUP}</w:sectPr></w:body></w:document>`,
  );
  for (const part of parts) zip.file(part.path, part.xml);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

/** 解包读一个部件；没有这个部件返回 null。 */
export async function readDocxPart(buffer, part) {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file(part);
  return file ? file.async("string") : null;
}

/** 修订用例的文档：段落按下标取（编辑器里的块标识是 p0、p1……）。 */
export const REVIEW_FIXTURE = {
  PLAIN_ID: "p0",
  PLAIN_TEXT: "E2E plain paragraph",
  REVISED_ID: "p1",
  INSERTED_TEXT: "inserted words",
  DELETED_TEXT: "deleted words",
  TARGET_ID: "p2",
  TARGET_TEXT: "E2E tracked edit target",
  COMMENTED_ID: "p3",
  COMMENT_TEXT: "root note",
  INSERT_AUTHOR: "Alice",
  DELETE_AUTHOR: "Bob",
};

/** 一处插入（Alice）、一处删除（Bob）、一条批注，加两段纯文字。 */
export function reviewFixtureSpec() {
  const f = REVIEW_FIXTURE;
  const body = [
    paragraph(run(f.PLAIN_TEXT)),
    paragraph(
      run("Kept ") +
        insertion(1, f.INSERT_AUTHOR, f.INSERTED_TEXT) +
        run(" middle ") +
        deletion(2, f.DELETE_AUTHOR, f.DELETED_TEXT) +
        run(" tail"),
    ),
    paragraph(run(f.TARGET_TEXT)),
    paragraph(commented([5], run("Noted")) + run(" here")),
  ].join("");
  return { body, comments: [{ id: 5, author: f.DELETE_AUTHOR, text: f.COMMENT_TEXT }] };
}

/** 大文档夹具的规模；改这里的数，用例里的断言跟着变。 */
export const LARGE_FIXTURE = {
  PAGES: 100,
  PARAGRAPHS_PER_PAGE: 12,
  /** 每页 4 串批注，其中第 1 串带 1 条回复：每页 5 条。 */
  THREADS_PER_PAGE: 4,
  COMMENTS: 500,
  THREADS: 400,
  /** 每 4 页有 1 串已解决。 */
  RESOLVED_THREADS: 25,
  /** 每 10 页有 1 处插入和 1 处删除。 */
  REVISIONS: 20,
  FOOTER_PREFIX: "Page ",
  FIRST_PARAGRAPH_TEXT: "Page 1 heading of the large review fixture",
  AUTHORS: ["Alice", "Bob", "Carol", "Dave", "Erin"],
};

const LARGE_SENTENCE =
  "The quick brown fox jumps over the lazy dog while the reviewers keep adding notes to this line";
/** 批注所在的段落（页内下标）；第一个带回复。 */
const LARGE_COMMENT_PARAGRAPHS = [1, 3, 5, 7];
const LARGE_RESOLVED_PARAGRAPH = 7;
const LARGE_INSERT_PARAGRAPH = 9;
const LARGE_DELETE_PARAGRAPH = 10;

/**
 * 100 页、500 条批注的文档：每页第一段带「段前分页」，页数由文档自己定死，不依赖排版结果。
 * 批注 id 从 0 连续编；修订 id 从 10000 起，与批注 id 不相交。
 */
export function largeReviewFixtureSpec() {
  const f = LARGE_FIXTURE;
  const comments = [];
  const paragraphs = [];
  let revisionId = 10_000;
  const authorOf = (index) => f.AUTHORS[index % f.AUTHORS.length];
  for (let page = 0; page < f.PAGES; page += 1) {
    for (let index = 0; index < f.PARAGRAPHS_PER_PAGE; index += 1) {
      const pPr = index === 0 && page > 0 ? "<w:pageBreakBefore/>" : "";
      if (index === 0) {
        paragraphs.push(
          paragraph(run(`Page ${page + 1} heading of the large review fixture`), pPr),
        );
        continue;
      }
      const lead = `Section ${page + 1}.${index} `;
      if (LARGE_COMMENT_PARAGRAPHS.includes(index)) {
        const rootId = comments.length;
        const ids = [rootId];
        comments.push({
          id: rootId,
          author: authorOf(rootId),
          text: `Note ${rootId} on page ${page + 1}`,
          done: index === LARGE_RESOLVED_PARAGRAPH && page % 4 === 0,
        });
        if (index === LARGE_COMMENT_PARAGRAPHS[0]) {
          const replyId = comments.length;
          ids.push(replyId);
          comments.push({
            id: replyId,
            parentId: rootId,
            author: authorOf(replyId),
            text: `Reply ${replyId} to note ${rootId}`,
          });
        }
        const anchor = commented(ids, run("commented words"));
        paragraphs.push(paragraph(run(lead) + anchor + run(`. ${LARGE_SENTENCE}.`)));
        continue;
      }
      const revised = page % 10 === 5;
      if (revised && index === LARGE_INSERT_PARAGRAPH) {
        const mark = insertion(revisionId++, f.AUTHORS[0], "inserted on review ");
        paragraphs.push(paragraph(run(lead) + mark + run(`${LARGE_SENTENCE}.`)));
        continue;
      }
      if (revised && index === LARGE_DELETE_PARAGRAPH) {
        const mark = deletion(revisionId++, f.AUTHORS[1], "deleted on review ");
        paragraphs.push(paragraph(run(lead) + mark + run(`${LARGE_SENTENCE}.`)));
        continue;
      }
      paragraphs.push(paragraph(run(`${lead}${LARGE_SENTENCE}.`)));
    }
  }
  return { body: paragraphs.join(""), comments, footerPrefix: f.FOOTER_PREFIX };
}
