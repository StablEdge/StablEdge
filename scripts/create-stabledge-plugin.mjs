import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}
const pluginId = args.get("--id");
const output = resolve(args.get("--out") ?? `./${pluginId ?? "stabledge-plugin"}`);
const name = args.get("--name") ?? pluginId;
if (!pluginId || !/^[a-z][a-z0-9.-]{2,63}$/.test(pluginId)) {
  throw new Error("--id must match ^[a-z][a-z0-9.-]{2,63}$");
}

const TEMPLATE_DIRECTORIES = {
  workspace: "plugin/templates/workspace-basic",
  worker: "plugin/templates/worker-basic",
  window: "plugin/templates/window-basic",
};
const templateName = args.get("--template") ?? "workspace";
if (!Object.hasOwn(TEMPLATE_DIRECTORIES, templateName)) {
  throw new Error(`--template must be one of: ${Object.keys(TEMPLATE_DIRECTORIES).join(", ")}`);
}
const template = resolve(root, TEMPLATE_DIRECTORIES[templateName]);
await mkdir(dirname(output), { recursive: true });
await mkdir(output, { recursive: false });
await cp(resolve(template, "payload"), resolve(output, "payload"), { recursive: true });
const source = await readFile(resolve(template, "plugin.template.json"), "utf8");
const manifest = JSON.parse(
  source.replaceAll("{{plugin_id}}", pluginId).replaceAll("{{plugin_name}}", name),
);

async function filesUnder(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const outputFiles = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) outputFiles.push(...(await filesUnder(path)));
    else if (entry.isFile()) outputFiles.push(path);
  }
  return outputFiles;
}

for (const file of await filesUnder(resolve(output, "payload"))) {
  const key = relative(output, file).replaceAll("\\", "/");
  let bytes = await readFile(file);
  if (key === "payload/agent/SKILL.md") {
    const rendered = bytes
      .toString("utf8")
      .replaceAll("{{plugin_id}}", pluginId)
      .replaceAll("{{plugin_name}}", name);
    await writeFile(file, rendered, "utf8");
    bytes = Buffer.from(rendered, "utf8");
  }
  manifest.files[key] = createHash("sha256").update(bytes).digest("hex");
}
await writeFile(resolve(output, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Created ${basename(output)} at ${output}`);
