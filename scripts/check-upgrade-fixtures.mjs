import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "upgrade");
const files = fs
  .readdirSync(root)
  .filter((name) => name.endsWith(".json"))
  .sort();

if (files.length < 3) {
  throw new Error(`upgrade fixture matrix requires at least 3 samples, found ${files.length}`);
}

const required = [
  "fixture_version",
  "source_app_version",
  "user_schema_version",
  "auth_tenant_id",
  "principal_key",
  "workspace_count",
  "thread_count",
  "memory_count",
];
const forbiddenKey = /(token|password|secret|private_key|refresh|ciphertext)/i;
const versions = new Set();

for (const file of files) {
  const fixture = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
  for (const key of required) {
    if (!(key in fixture)) throw new Error(`${file}: missing ${key}`);
  }
  if (fixture.fixture_version !== 1) {
    throw new Error(`${file}: unsupported fixture_version ${fixture.fixture_version}`);
  }
  if (!/^p2_[a-z0-9_]+$/i.test(fixture.principal_key)) {
    throw new Error(`${file}: principal_key must be a synthetic p2 key`);
  }
  if (
    !Number.isInteger(fixture.user_schema_version) ||
    fixture.user_schema_version < 1 ||
    !Number.isInteger(fixture.workspace_count) ||
    fixture.workspace_count < 1 ||
    !Number.isInteger(fixture.thread_count) ||
    fixture.thread_count < 0 ||
    !Number.isInteger(fixture.memory_count) ||
    fixture.memory_count < 0
  ) {
    throw new Error(`${file}: invalid numeric fixture field`);
  }
  for (const key of Object.keys(fixture)) {
    if (forbiddenKey.test(key)) throw new Error(`${file}: forbidden secret-shaped field ${key}`);
  }
  versions.add(fixture.source_app_version);
}

if (versions.size < 3) {
  throw new Error(
    `upgrade fixture matrix requires 3 distinct source versions, found ${versions.size}`,
  );
}

console.log(`upgrade fixtures: ${files.length} samples across ${versions.size} versions`);
