import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
// 目录（每个 code 的 textKey）在 dabErrorCatalog.ts（Skill 类拆在 dabSkillErrorCatalog.ts），
// unknown 兜底仍在 dabErrorPolicy.ts；几份合起来核对。
const catalogPaths = [
  path.join(root, "src/entities/errors/dabErrorCatalog.ts"),
  path.join(root, "src/entities/errors/dabSkillErrorCatalog.ts"),
  path.join(root, "src/entities/errors/dabAccountGateErrorCatalog.ts"),
  path.join(root, "src/entities/errors/dabErrorPolicy.ts"),
];
const codesPath = path.join(root, "src/entities/errors/dabErrorCodes.ts");
const source = catalogPaths.map((file) => fs.readFileSync(file, "utf8")).join("\n");
const codesSource = fs.readFileSync(codesPath, "utf8");

const textKeys = [...source.matchAll(/textKey:\s*"([^"]+)"/g)].map((match) => match[1]);
const codes = [...codesSource.matchAll(/^\s+[A-Z][A-Z0-9_]+:\s*"([^"]+)",$/gm)].map(
  (match) => match[1],
);

const failures = [];
if (new Set(textKeys).size !== textKeys.length)
  failures.push("catalog contains duplicate text keys");
if (new Set(codes).size !== codes.length) failures.push("DAB error code values are not unique");
if (textKeys.length !== codes.length + 1 || !textKeys.includes("errors.codes.unknown")) {
  failures.push(`catalog/code/fallback count differs: ${textKeys.length}/${codes.length}/1`);
}

for (const locale of ["zh-CN", "en-US"]) {
  const localePath = path.join(root, `src/i18n/locales/${locale}/chat.json`);
  const messages = JSON.parse(fs.readFileSync(localePath, "utf8"));
  for (const key of textKeys) {
    if (typeof messages[key] !== "string" || !messages[key].trim()) {
      failures.push(`${locale} is missing ${key}`);
    }
  }
}

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return walk(target);
    return /\.(?:ts|tsx)$/.test(entry.name) ? [target] : [];
  });
}

const allowed = [
  `${path.sep}entities${path.sep}errors${path.sep}`,
  `${path.sep}generated${path.sep}`,
];
for (const file of walk(path.join(root, "src"))) {
  if (allowed.some((part) => file.includes(part)) || /\.test\.tsx?$/.test(file)) continue;
  const content = fs.readFileSync(file, "utf8");
  for (const code of codes) {
    if (content.includes(`"${code}"`) || content.includes(`'${code}'`)) {
      failures.push(`${path.relative(root, file)} contains raw DAB code ${code}`);
    }
  }
}

if (failures.length) {
  console.error(failures.map((failure) => `ERROR: ${failure}`).join("\n"));
  process.exit(1);
}
console.log(`DAB error catalog OK: ${codes.length} codes, ${textKeys.length} text policies`);
