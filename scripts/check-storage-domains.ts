import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const registryPath = path.join(root, "src-tauri/src/storage/domains/registry_compact.rs");
const storagePath = path.join(root, "src/platform/storage.ts");
const failures: string[] = [];

function walk(directory: string, extensions: RegExp): string[] {
  const result: string[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (["node_modules", "dist", "target", "fixtures"].includes(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...walk(absolute, extensions));
    else if (extensions.test(entry.name)) result.push(absolute);
  }
  return result;
}

function codeWithoutComments(source: string, language: string): string {
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (language === "python" && char === "#") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        output += source[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      index += 2;
      continue;
    }
    if (['"', "'", "`"].includes(char)) {
      const triple = language === "python" && source.slice(index, index + 3) === char.repeat(3);
      const delimiter = triple ? char.repeat(3) : char;
      output += delimiter;
      index += delimiter.length;
      while (index < source.length && source.slice(index, index + delimiter.length) !== delimiter) {
        output += source[index];
        if (source[index] === "\\" && !triple && index + 1 < source.length) {
          index += 1;
          output += source[index];
        }
        index += 1;
      }
      output += delimiter;
      index += delimiter.length;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

function stringValues(source: string, language: string): string[] {
  const code = codeWithoutComments(source, language);
  const values: string[] = [];
  const pattern = /(["'`])([^"'`\r\n]{0,1024})\1/g;
  for (const match of code.matchAll(pattern)) {
    if (!match[2].includes("${")) values.push(match[2]);
  }
  return values;
}

function databaseLiterals(source: string, language: string): string[] {
  const code = codeWithoutComments(source, language);
  const databases = new Set<string>();
  const patterns = [
    /(?:const\s+[A-Za-z0-9_]+[^=\r\n]*|[A-Z][A-Z0-9_]*\s*)=\s*["']([A-Za-z0-9_-]+\.db)["']/g,
    /\.join\(\s*["']([A-Za-z0-9_-]+\.db)["']\s*\)/g,
    /\/\s*["']([A-Za-z0-9_-]+\.db)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) databases.add(match[1]);
  }
  return [...databases];
}

const registry = fs.readFileSync(registryPath, "utf8");
const domainLines = registry
  .split(/\r?\n/)
  .filter((line) =>
    /^(?:domain|recoverable_domain|credential_recoverable_domain)\(/.test(line.trimStart()),
  );
const definitions = domainLines.map((line) => {
  const quoted = [...line.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  return { id: quoted[0] ?? "", location: quoted[2] ?? "" };
});
const ids = definitions.map(({ id }) => id);
const uniqueIds = new Set(ids);
if (ids.length === 0) failures.push("StorageDomainRegistry is empty");
if (uniqueIds.size !== ids.length) failures.push("StorageDomainRegistry contains duplicate ids");
const registeredDatabases = new Set(
  definitions
    .map(({ location }) => path.posix.basename(location))
    .filter((location) => location.endsWith(".db")),
);
const registeredLocations = new Set(definitions.map(({ location }) => location));

const storageSource = fs.readFileSync(storagePath, "utf8");
const storageManifestValues = new Set(stringValues(storageSource, "typescript"));
for (const symbol of ["STORAGE_KEY", "PERSIST_KEY", "DYNAMIC_STORAGE_KEY"]) {
  if (!storageSource.includes(`export const ${symbol}`)) {
    failures.push(`missing frontend storage manifest: ${symbol}`);
  }
}

function validateSource(
  label: string,
  source: string,
  language: string,
  knownDatabases = registeredDatabases,
  knownLocations = registeredLocations,
  knownFrontendKeys = storageManifestValues,
): string[] {
  const found: string[] = [];
  const code = codeWithoutComments(source.replace(/#\[cfg\(test\)\][\s\S]*$/m, ""), language);
  for (const database of databaseLiterals(code, language)) {
    if (!knownDatabases.has(database)) {
      found.push(`unregistered database: ${database}`);
    }
  }
  const directoryConstants = new Map(
    [...code.matchAll(/(?:pub\s+)?const\s+([A-Z][A-Z0-9_]*):[^=]+=\s*"([a-z][a-z0-9_-]+)"/g)].map(
      (match) => [match[1], match[2]],
    ),
  );
  for (const match of code.matchAll(
    /\b(?:user_root|cache_dir)\s*\.join\(\s*([A-Z][A-Z0-9_]*)\s*\)/g,
  )) {
    const segment = directoryConstants.get(match[1]);
    if (segment && ![...knownLocations].some((location) => location.includes(`/${segment}`))) {
      found.push(`unregistered user-root directory: ${segment}`);
    }
  }
  for (const match of code.matchAll(
    /(?:localStorage|sessionStorage)(?:\?\.)?\.(?:getItem|setItem|removeItem)\(\s*(["'])([^"']+)\1/g,
  )) {
    if (!knownFrontendKeys.has(match[2])) {
      found.push(`unregistered frontend storage key: ${match[2]}`);
    }
  }
  if (
    /(?:localStorage|sessionStorage)(?:\?\.)?\.(?:getItem|setItem|removeItem)\(\s*`[^`]*\$\{/.test(
      code,
    )
  ) {
    found.push("dynamic storage key must use src/platform/storage.ts");
  }
  if (/\bpersist\s*\(/.test(code)) {
    for (const match of code.matchAll(/\bname\s*:\s*(["'])([^"']+)\1/g)) {
      if (!knownFrontendKeys.has(match[2])) {
        found.push(`unregistered Zustand persist key: ${match[2]}`);
      }
    }
  }
  return found.map((finding) => `${label}: ${finding}`);
}

const sourceFiles = [
  ...walk(path.join(root, "src"), /\.(ts|tsx)$/),
  ...walk(path.join(root, "src-tauri/src"), /\.rs$/),
  ...walk(path.join(root, "python/app"), /\.py$/),
].filter(
  (file) =>
    file !== storagePath &&
    file !== registryPath &&
    !/[\\/]tests?[\\/]/.test(file) &&
    !/(?:^|[\\/])(?:test_[^\\/]+|[^\\/]+_tests?)\.(?:rs|py|ts|tsx)$/.test(file),
);
const pathsSource = fs.readFileSync(path.join(root, "src-tauri/src/state/paths.rs"), "utf8");
const nonDomainPathConstants = new Set([
  "TENANTS",
  "USERS",
  "MIGRATED_FROM_V0",
  "CLAIMED_BY_ACCOUNT",
  "DEFAULT_TENANT_ID",
]);
for (const match of pathsSource.matchAll(
  /pub(?:\(crate\))?\s+const\s+([A-Z][A-Z0-9_]*):\s*&str\s*=\s*"([^"]+)"/g,
)) {
  if (
    !nonDomainPathConstants.has(match[1]) &&
    ![...registeredLocations].some((location) => location.includes(`/${match[2]}`))
  ) {
    failures.push(`unregistered user-root directory: ${match[1]}=${match[2]}`);
  }
}
const discoveredDatabases = new Set<string>();
for (const file of sourceFiles) {
  const language = file.endsWith(".py") ? "python" : file.endsWith(".rs") ? "rust" : "typescript";
  const source = fs.readFileSync(file, "utf8");
  failures.push(
    ...validateSource(path.relative(root, file).replaceAll("\\", "/"), source, language),
  );
  for (const database of databaseLiterals(source, language)) discoveredDatabases.add(database);
}
for (const database of registeredDatabases) {
  if (!discoveredDatabases.has(database) && database !== "terminal_history.db") {
    failures.push(`registered database is not discoverable in production source: ${database}`);
  }
}

type GateFixture = { name: string; language: string; source: string; expected: string };
const fixturePath = path.join(root, "scripts/fixtures/storage-domains/unregistered.json");
const fixtures = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as GateFixture[];
for (const fixture of fixtures) {
  const findings = validateSource(
    `fixture:${fixture.name}`,
    fixture.source,
    fixture.language,
    new Set(),
    new Set(),
    new Set(),
  );
  if (!findings.some((finding) => finding.includes(fixture.expected))) {
    failures.push(`gate fixture did not fail as expected: ${fixture.name}`);
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`[check:storage-domains] ${failure}`);
  process.exit(1);
}

console.log(
  `[check:storage-domains] ${ids.length} domains, ${discoveredDatabases.size} databases and frontend key manifests OK`,
);
