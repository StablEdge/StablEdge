#!/usr/bin/env node
// 纯终端宿主 stabledge-host.exe 的导入表核对：常规导入里不许有 user32.dll / gdi32.dll。
//
// 宿主在没有交互桌面的机器上（服务会话、SSH）也要能起来，且不让图形子系统 DLL 载入：
// `build_host.rs` 把 user32 / gdi32 / shcore 改成 `/DELAYLOAD`，截屏等图形调用第一次发生时才载入，
// `host::capabilities` 在没有桌面时根本不调它们。这里读 exe 的 PE 导入目录（数据目录 1）和
// 延迟导入目录（数据目录 13）：前者里出现禁用 DLL 就失败，后者允许。
//
// 用法：node scripts/check-host-imports.mjs [exe 路径]
//   缺省路径：src-tauri/target/no-gui/release/stabledge-host.exe（tui-dist 的宿主产物位置，本脚本不编译）。
//   tui-dist 在 Windows 上签名前对实际拷进包的宿主做同一道检查（见 scripts/tui-dist.mjs）。
// 退出码：0 干净；1 常规导入里有禁用 DLL；2 文件不存在、读不了或不是 PE。
// 单测：scripts/check-host-imports.test.mjs（代码里生成最小 PE 夹具）。

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOG = "[check:host-imports]";
export const DEFAULT_EXE = "src-tauri/target/no-gui/release/stabledge-host.exe";
export const EXIT_FORBIDDEN = 1;
export const EXIT_UNREADABLE = 2;

/** 常规导入里不许出现的 DLL（小写比较）。 */
export const FORBIDDEN_DLLS = Object.freeze(["user32.dll", "gdi32.dll"]);

const DOS_MAGIC = "MZ";
const PE_SIGNATURE = "PE\0\0";
const E_LFANEW_OFFSET = 0x3c;
const PE_SIGNATURE_SIZE = 4;
const COFF_HEADER_SIZE = 20;
const COFF_SECTION_COUNT = 2;
const COFF_OPTIONAL_HEADER_SIZE = 16;
export const PE32_MAGIC = 0x10b;
export const PE32_PLUS_MAGIC = 0x20b;
/** 可选头里 ImageBase、NumberOfRvaAndSizes 与数据目录的偏移：PE32 / PE32+ 不同。 */
const LAYOUT = Object.freeze({
  [PE32_MAGIC]: { imageBase: 28, rvaCount: 92, directories: 96 },
  [PE32_PLUS_MAGIC]: { imageBase: 24, rvaCount: 108, directories: 112 },
});
const DIRECTORY_ENTRY_SIZE = 8;
export const IMPORT_DIRECTORY = 1;
export const DELAY_IMPORT_DIRECTORY = 13;
const SECTION_HEADER_SIZE = 40;
const SECTION_VIRTUAL_SIZE = 8;
const SECTION_VIRTUAL_ADDRESS = 12;
const SECTION_RAW_SIZE = 16;
const SECTION_RAW_POINTER = 20;
export const IMPORT_DESCRIPTOR_SIZE = 20;
const IMPORT_NAME_OFFSET = 12;
export const DELAY_DESCRIPTOR_SIZE = 32;
const DELAY_NAME_OFFSET = 4;
/** 延迟导入描述符 Attributes 的第 0 位：置位时字段是 RVA，否则（VC6 旧格式）是 VA。 */
const DELAY_ATTRIBUTE_RVA = 1;

class PeError extends Error {}

function u16(buf, at) {
  if (at < 0 || at + 2 > buf.length) throw new PeError(`读越界：${at}`);
  return buf.readUInt16LE(at);
}

function u32(buf, at) {
  if (at < 0 || at + 4 > buf.length) throw new PeError(`读越界：${at}`);
  return buf.readUInt32LE(at);
}

function cString(buf, at) {
  if (at < 0 || at >= buf.length) throw new PeError(`名字越界：${at}`);
  const end = buf.indexOf(0, at);
  return buf.toString("latin1", at, end < 0 ? buf.length : end);
}

function headers(buf) {
  if (buf.toString("latin1", 0, DOS_MAGIC.length) !== DOS_MAGIC) throw new PeError("不是 MZ 文件");
  const pe = u32(buf, E_LFANEW_OFFSET);
  if (buf.toString("latin1", pe, pe + PE_SIGNATURE_SIZE) !== PE_SIGNATURE)
    throw new PeError("没有 PE 签名");
  const coff = pe + PE_SIGNATURE_SIZE;
  const optional = coff + COFF_HEADER_SIZE;
  const magic = u16(buf, optional);
  const layout = LAYOUT[magic];
  if (!layout) throw new PeError(`不认识的可选头 magic：0x${magic.toString(16)}`);
  const imageBase =
    magic === PE32_PLUS_MAGIC
      ? buf.readBigUInt64LE(optional + layout.imageBase)
      : BigInt(u32(buf, optional + layout.imageBase));
  const sections = [];
  const first = optional + u16(buf, coff + COFF_OPTIONAL_HEADER_SIZE);
  for (let i = 0; i < u16(buf, coff + COFF_SECTION_COUNT); i += 1) {
    const at = first + i * SECTION_HEADER_SIZE;
    sections.push({
      virtualAddress: u32(buf, at + SECTION_VIRTUAL_ADDRESS),
      span: Math.max(u32(buf, at + SECTION_VIRTUAL_SIZE), u32(buf, at + SECTION_RAW_SIZE)),
      rawPointer: u32(buf, at + SECTION_RAW_POINTER),
    });
  }
  const directory = (index) => {
    if (index >= u32(buf, optional + layout.rvaCount)) return 0;
    return u32(buf, optional + layout.directories + index * DIRECTORY_ENTRY_SIZE);
  };
  return { imageBase, sections, directory };
}

function offsetOf(sections, rva) {
  const section = sections.find((s) => rva >= s.virtualAddress && rva < s.virtualAddress + s.span);
  if (!section) throw new PeError(`RVA 0x${rva.toString(16)} 不在任何节里`);
  return rva - section.virtualAddress + section.rawPointer;
}

function importNames(buf, sections, start) {
  const names = [];
  for (let at = offsetOf(sections, start); ; at += IMPORT_DESCRIPTOR_SIZE) {
    const descriptor = buf.subarray(at, at + IMPORT_DESCRIPTOR_SIZE);
    if (descriptor.length < IMPORT_DESCRIPTOR_SIZE) throw new PeError("导入目录没有结束项");
    if (descriptor.every((byte) => byte === 0)) return names;
    names.push(cString(buf, offsetOf(sections, u32(buf, at + IMPORT_NAME_OFFSET))));
  }
}

function delayImportNames(buf, sections, start, imageBase) {
  const names = [];
  for (let at = offsetOf(sections, start); ; at += DELAY_DESCRIPTOR_SIZE) {
    const descriptor = buf.subarray(at, at + DELAY_DESCRIPTOR_SIZE);
    if (descriptor.length < DELAY_DESCRIPTOR_SIZE) throw new PeError("延迟导入目录没有结束项");
    const name = u32(buf, at + DELAY_NAME_OFFSET);
    if (name === 0) return names;
    const isRva = (u32(buf, at) & DELAY_ATTRIBUTE_RVA) !== 0;
    const rva = isRva ? name : Number(BigInt(name) - imageBase);
    names.push(cString(buf, offsetOf(sections, rva)));
  }
}

/** PE 文件内容 → `{imports, delayImports}`（DLL 名，原样大小写）。不是 PE 时抛错。 */
export function parsePeImports(buf) {
  const { imageBase, sections, directory } = headers(buf);
  const importRva = directory(IMPORT_DIRECTORY);
  const delayRva = directory(DELAY_IMPORT_DIRECTORY);
  return {
    imports: importRva ? importNames(buf, sections, importRva) : [],
    delayImports: delayRva ? delayImportNames(buf, sections, delayRva, imageBase) : [],
  };
}

/** 常规导入里命中禁用名单的 DLL（小写）。延迟导入不算。 */
export function forbiddenImports(parsed, forbidden = FORBIDDEN_DLLS) {
  const banned = new Set(forbidden.map((name) => name.toLowerCase()));
  return parsed.imports.map((name) => name.toLowerCase()).filter((name) => banned.has(name));
}

function main() {
  const exe = resolve(REPO, process.argv[2] ?? DEFAULT_EXE);
  let parsed;
  try {
    parsed = parsePeImports(readFileSync(exe));
  } catch (error) {
    console.error(`${LOG} 读不了 ${exe}：${error.message}`);
    process.exit(EXIT_UNREADABLE);
  }
  const hits = forbiddenImports(parsed);
  if (hits.length > 0) {
    for (const name of hits) {
      console.error(
        `${LOG} FAIL: ${exe} 的常规导入里有 ${name}；应在 build_host.rs 里改成 /DELAYLOAD`,
      );
    }
    process.exit(EXIT_FORBIDDEN);
  }
  console.log(
    `${LOG} OK · 常规导入 ${parsed.imports.length} 个，延迟导入：${parsed.delayImports.join(", ") || "无"}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
