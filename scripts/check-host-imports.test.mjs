import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_EXE,
  DELAY_DESCRIPTOR_SIZE,
  DELAY_IMPORT_DIRECTORY,
  FORBIDDEN_DLLS,
  forbiddenImports,
  IMPORT_DESCRIPTOR_SIZE,
  IMPORT_DIRECTORY,
  parsePeImports,
  PE32_MAGIC,
  PE32_PLUS_MAGIC,
} from "./check-host-imports.mjs";

// 最小 PE 夹具：DOS 头 + PE 签名 + COFF 头 + 可选头 + 一个节，节里放导入目录、延迟导入目录和 DLL 名。
const E_LFANEW = 0x40;
const SECTION_RVA = 0x1000;
const SECTION_RAW = 0x400;
const SECTION_SIZE = 0x400;
const DIRECTORY_COUNT = 16;
const MACHINE_AMD64 = 0x8664;
const MACHINE_I386 = 0x14c;
const PE32_IMAGE_BASE = 0x400000;
const PE32_PLUS_IMAGE_BASE = 0x140000000n;
const SHAPES = {
  [PE32_PLUS_MAGIC]: {
    optionalSize: 240,
    imageBase: 24,
    rvaCount: 108,
    directories: 112,
    machine: MACHINE_AMD64,
  },
  [PE32_MAGIC]: {
    optionalSize: 224,
    imageBase: 28,
    rvaCount: 92,
    directories: 96,
    machine: MACHINE_I386,
  },
};

function buildPe({
  imports = [],
  delayImports = [],
  magic = PE32_PLUS_MAGIC,
  legacyDelay = false,
} = {}) {
  const shape = SHAPES[magic];
  const section = Buffer.alloc(SECTION_SIZE);
  let cursor = 0;
  const alloc = (size) => {
    const at = cursor;
    cursor += size;
    return at;
  };
  const importDir = alloc(IMPORT_DESCRIPTOR_SIZE * (imports.length + 1));
  const delayDir = alloc(DELAY_DESCRIPTOR_SIZE * (delayImports.length + 1));
  const name = (text) => {
    const at = alloc(text.length + 1);
    section.write(text, at, "latin1");
    return SECTION_RVA + at;
  };
  imports.forEach((dll, i) => {
    const at = importDir + i * IMPORT_DESCRIPTOR_SIZE;
    section.writeUInt32LE(name(dll), at + 12);
    section.writeUInt32LE(SECTION_RVA, at + 16);
  });
  delayImports.forEach((dll, i) => {
    const at = delayDir + i * DELAY_DESCRIPTOR_SIZE;
    const rva = name(dll);
    section.writeUInt32LE(legacyDelay ? 0 : 1, at);
    section.writeUInt32LE(legacyDelay ? PE32_IMAGE_BASE + rva : rva, at + 4);
  });

  const buf = Buffer.alloc(SECTION_RAW + SECTION_SIZE);
  buf.write("MZ", 0, "latin1");
  buf.writeUInt32LE(E_LFANEW, 0x3c);
  buf.write("PE\0\0", E_LFANEW, "latin1");
  const coff = E_LFANEW + 4;
  buf.writeUInt16LE(shape.machine, coff);
  buf.writeUInt16LE(1, coff + 2);
  buf.writeUInt16LE(shape.optionalSize, coff + 16);
  const optional = coff + 20;
  buf.writeUInt16LE(magic, optional);
  if (magic === PE32_PLUS_MAGIC)
    buf.writeBigUInt64LE(PE32_PLUS_IMAGE_BASE, optional + shape.imageBase);
  else buf.writeUInt32LE(PE32_IMAGE_BASE, optional + shape.imageBase);
  buf.writeUInt32LE(DIRECTORY_COUNT, optional + shape.rvaCount);
  const directory = (index, rva, size) => {
    buf.writeUInt32LE(rva, optional + shape.directories + index * 8);
    buf.writeUInt32LE(size, optional + shape.directories + index * 8 + 4);
  };
  if (imports.length) directory(IMPORT_DIRECTORY, SECTION_RVA + importDir, IMPORT_DESCRIPTOR_SIZE);
  if (delayImports.length)
    directory(DELAY_IMPORT_DIRECTORY, SECTION_RVA + delayDir, DELAY_DESCRIPTOR_SIZE);
  const header = optional + shape.optionalSize;
  buf.write(".rdata", header, "latin1");
  buf.writeUInt32LE(SECTION_SIZE, header + 8);
  buf.writeUInt32LE(SECTION_RVA, header + 12);
  buf.writeUInt32LE(SECTION_SIZE, header + 16);
  buf.writeUInt32LE(SECTION_RAW, header + 20);
  section.copy(buf, SECTION_RAW);
  return buf;
}

test("reads regular and delay imports from a PE32+ image", () => {
  const parsed = parsePeImports(
    buildPe({ imports: ["KERNEL32.dll", "ws2_32.dll"], delayImports: ["USER32.dll", "GDI32.dll"] }),
  );
  assert.deepEqual(parsed, {
    imports: ["KERNEL32.dll", "ws2_32.dll"],
    delayImports: ["USER32.dll", "GDI32.dll"],
  });
});

test("user32 or gdi32 in regular imports fails, case-insensitively", () => {
  const parsed = parsePeImports(buildPe({ imports: ["KERNEL32.dll", "USER32.dll", "gdi32.DLL"] }));
  assert.deepEqual(forbiddenImports(parsed), ["user32.dll", "gdi32.dll"]);
});

test("delay-loaded user32 and gdi32 are allowed", () => {
  const parsed = parsePeImports(
    buildPe({ imports: ["KERNEL32.dll"], delayImports: ["user32.dll", "gdi32.dll"] }),
  );
  assert.deepEqual(forbiddenImports(parsed), []);
});

test("PE32 images and legacy VA-based delay descriptors are read too", () => {
  const parsed = parsePeImports(
    buildPe({
      magic: PE32_MAGIC,
      imports: ["KERNEL32.dll"],
      delayImports: ["user32.dll"],
      legacyDelay: true,
    }),
  );
  assert.deepEqual(parsed, { imports: ["KERNEL32.dll"], delayImports: ["user32.dll"] });
});

test("an image without import directories has no imports", () => {
  assert.deepEqual(parsePeImports(buildPe()), { imports: [], delayImports: [] });
});

test("non-PE input is rejected", () => {
  assert.throws(() => parsePeImports(Buffer.from("not a pe file at all, just text")));
  const noSignature = buildPe({ imports: ["KERNEL32.dll"] });
  noSignature.write("XX", E_LFANEW, "latin1");
  assert.throws(() => parsePeImports(noSignature));
});

test("forbidden list and default path are the documented ones", () => {
  assert.deepEqual([...FORBIDDEN_DLLS], ["user32.dll", "gdi32.dll"]);
  assert.equal(DEFAULT_EXE, "src-tauri/target/no-gui/release/stabledge-host.exe");
});
