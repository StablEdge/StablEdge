import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import prettier from "prettier";
import {
  corruptedLocalizedTextPaths,
  escapeNonAsciiJson,
  isAsciiText,
  isIgnoredPayloadArtifact,
} from "./plugin-text-integrity.mjs";
import { packIconError } from "./plugin-icon-gate.mjs";
import { manifestFieldOrder, manifestSigningPayload } from "./plugin-manifest-signing-payload.mjs";
import { lintPluginUiColors } from "./plugin-ui-color-lint.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const protocolRegistry = JSON.parse(
  await readFile(resolve(root, "plugin/protocol/v1/registry.json"), "utf8"),
);
const packFailedCode = protocolRegistry.errors.find((code) => code === "PLUGIN_PACK_FAILED");
if (!packFailedCode) {
  throw new Error("plugin protocol registry does not define the packaging failure code");
}
process.on("uncaughtException", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error(JSON.stringify({ code: packFailedCode, message, retryable: false }));
  process.exitCode = 1;
});
const input = resolve(process.argv[2] ?? "");
const requestedOutput = process.argv[3];
if (!process.argv[2]) {
  throw new Error("usage: npm run plugin:pack -- <plugin-directory> [output.seplugin]");
}

const manifestPath = resolve(input, "plugin.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
const corruptedTextPaths = corruptedLocalizedTextPaths(manifest);
if (corruptedTextPaths.length > 0) {
  throw new Error(
    `localized text appears corrupted; refusing to sign: ${corruptedTextPaths.join(", ")}`,
  );
}
const output = resolve(
  requestedOutput ?? `dist/plugins/${manifest.plugin_id}-${manifest.version}.seplugin`,
);

async function payloadFiles(directory) {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error(`symbolic link is forbidden: ${entry.name}`);
    const path = resolve(directory, entry.name);
    if (isIgnoredPayloadArtifact(relative(input, path))) continue;
    if (entry.isDirectory()) files.push(...(await payloadFiles(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

const files = {};
const payload = await payloadFiles(resolve(input, "payload"));
for (const path of payload) {
  const key = relative(input, path).replaceAll("\\", "/");
  files[key] = createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}
// 裸颜色只告警不阻断：写 stderr，保持 stdout 与退出码不变。
const colorWarnings = await lintPluginUiColors(Object.keys(files), (path) =>
  readFile(resolve(input, path), "utf8"),
);
for (const warning of colorWarnings) {
  console.warn(`warning ${warning.code}: ${warning.message}`);
}
manifest.files = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
const iconError = await packIconError(manifest, (path) => readFile(resolve(input, path)));
if (iconError) throw new Error(iconError);

const keyPath = resolve(root, "plugin/official/signing-key.local.json");
const { privateKeyPem } = JSON.parse(await readFile(keyPath, "utf8"));
const privateKey = createPrivateKey(privateKeyPem);
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).subarray(-32);
if (manifest.schema_version === 3) {
  manifest.publisher_key_id = createHash("sha256").update(publicKey).digest("hex");
}
const installer = await readFile(resolve(root, "src-tauri/src/plugin/installer.rs"), "utf8");
const keyMatch = /const OFFICIAL_PUBLISHER_KEY: \[u8; 32\] = \[([\s\S]*?)\];/.exec(installer);
const hostKey = Buffer.from(
  (keyMatch?.[1].match(/\d+/g) ?? []).map((value) => Number.parseInt(value, 10)),
);
if (!publicKey.equals(hostKey)) {
  throw new Error("local signing key does not match Host OFFICIAL_PUBLISHER_KEY");
}

const fieldOrder = manifestFieldOrder(manifest);
const signingPayload = manifestSigningPayload(manifest);
manifest.signature = sign(null, signingPayload, privateKey).toString("base64");

const ordered = {};
for (const field of fieldOrder) {
  if (field in manifest) ordered[field] = manifest[field];
}
const formattedManifest = await prettier.format(JSON.stringify(ordered), { parser: "json" });
const manifestJson = escapeNonAsciiJson(formattedManifest);
if (!isAsciiText(manifestJson)) {
  throw new Error("manifest serialization must remain ASCII-safe");
}
await writeFile(manifestPath, manifestJson, "utf8");

const zip = new JSZip();
const zipDate = new Date("1980-01-01T00:00:00.000Z");
zip.file("plugin.json", manifestJson, {
  date: zipDate,
  createFolders: false,
});
for (const path of payload) {
  zip.file(relative(input, path).replaceAll("\\", "/"), await readFile(path), {
    date: zipDate,
    createFolders: false,
  });
}
await mkdir(dirname(output), { recursive: true });
await writeFile(
  output,
  await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
    platform: "UNIX",
  }),
);
console.log(`Packaged signed plugin: ${output}`);
