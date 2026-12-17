import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { parseDocumentImages, referencedImageRelIds, sniffImageMime } from "./docx-images.mjs";

const IMAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);

function emf() {
  const bytes = new Uint8Array(48);
  bytes.set([0x01, 0, 0, 0]);
  bytes.set([0x20, 0x45, 0x4d, 0x46], 40); // " EMF"
  return bytes;
}

function rels(entries) {
  const body = entries
    .map(([id, target, extra = ""]) => `<Relationship Id="${id}" Type="${IMAGE_REL}" Target="${target}"${extra}/>`)
    .join("");
  return `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

async function zipWith(files) {
  const zip = new JSZip();
  for (const [path, data] of Object.entries(files)) zip.file(path, data);
  return JSZip.loadAsync(await zip.generateAsync({ type: "uint8array" }));
}

describe("图片格式按魔数判定", () => {
  it("常见格式与扩展名无关", () => {
    expect(sniffImageMime(PNG)).toBe("image/png");
    expect(sniffImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffImageMime(new TextEncoder().encode("GIF89a...."))).toBe("image/gif");
    expect(sniffImageMime(new TextEncoder().encode("BM\0\0\0\0"))).toBe("image/bmp");
    expect(sniffImageMime(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageMime(Uint8Array.from([0x49, 0x49, 0x2a, 0]))).toBe("image/tiff");
    expect(sniffImageMime(emf())).toBe("image/x-emf");
    expect(sniffImageMime(Uint8Array.from([0xd7, 0xcd, 0xc6, 0x9a, 0, 0]))).toBe("image/x-wmf");
    expect(sniffImageMime(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"/>'))).toBe("image/svg+xml");
    expect(sniffImageMime(Uint8Array.from([1, 2, 3, 4, 5]))).toBeNull();
  });
});

describe("正文图片部件", () => {
  it("引用按首次出现去重：a:blip（含非自闭合）与 v:imagedata 都算", () => {
    const xml =
      '<a:blip r:embed="rId5"><a:extLst/></a:blip><v:imagedata r:id="rId6" o:title=""/><a:blip r:embed="rId5"/>';
    expect(referencedImageRelIds(xml)).toEqual(["rId5", "rId6"]);
  });

  it("OPC 路径归一：相对 word/、包内绝对路径、.. 段、%XX 转义与大小写", async () => {
    const zip = await zipWith({
      "word/media/a.png": PNG,
      "media/b.png": PNG,
      "word/media/图 1.png": JPEG,
      "word/media/Upper.PNG": PNG,
    });
    const relsXml = rels([
      ["r1", "media/a.png"],
      ["r2", "../media/b.png"],
      ["r3", "/word/media/%E5%9B%BE%201.png"],
      ["r4", "media/upper.png"],
    ]);
    const doc = ["r1", "r2", "r3", "r4"].map((id) => `<a:blip r:embed="${id}"/>`).join("");
    const images = await parseDocumentImages(zip, relsXml, doc);
    expect(images.map((i) => [i.id, i.relationshipId, i.path, i.mime, i.drawable])).toEqual([
      ["img0", "r1", "word/media/a.png", "image/png", true],
      ["img1", "r2", "media/b.png", "image/png", true],
      ["img2", "r3", "word/media/图 1.png", "image/jpeg", true],
      ["img3", "r4", "word/media/Upper.PNG", "image/png", true],
    ]);
    expect(images.every((i) => i.dataBase64.length > 0)).toBe(true);
  });

  it("扩展名与内容不一致按内容；EMF 与缺失部件、外链图片不可直接绘制", async () => {
    const zip = await zipWith({ "word/media/x.png": JPEG, "word/media/y.png": emf() });
    const relsXml = rels([
      ["r1", "media/x.png"],
      ["r2", "media/y.png"],
      ["r3", "media/missing.png"],
      ["r4", "https://example.com/z.png", ' TargetMode="External"'],
    ]);
    const doc = '<a:blip r:embed="r1"/><a:blip r:embed="r2"/><a:blip r:embed="r3"/><a:blip r:link="r4"/>';
    const images = await parseDocumentImages(zip, relsXml, doc);
    expect(images.map((i) => [i.mime, i.drawable, i.dataBase64 === ""])).toEqual([
      ["image/jpeg", true, false],
      ["image/x-emf", false, false],
      [null, false, true],
      [null, false, true],
    ]);
    expect(images[3].external).toBe(true);
  });
});
