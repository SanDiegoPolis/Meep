import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { staticFiles } from "../server/static-files.js";

const root = new URL("../", import.meta.url);
const read = (name, encoding) => readFile(new URL(name, root), encoding);
const manifest = await read(".openai/hosting.json", "utf8");
const config = JSON.parse(manifest);
if (!config.project_id || config.d1 !== "DB" || config.static) {
  throw new Error("The Worker manifest needs a Sites project ID and the D1 binding DB.");
}

const [cities, zones, assets] = await Promise.all([
  read("server/data/cities.json.gz", "base64"),
  read("server/data/timezones.json", "utf8").then(JSON.parse),
  Promise.all(Object.entries(staticFiles).map(async ([path, [filename, type]]) => [
    path, { type, data: await read("public/" + filename, "utf8") },
  ])),
]);

await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["sites-worker/index.js"],
  outfile: "dist/server/index.js",
  bundle: true,
  format: "esm",
  target: "es2023",
  platform: "node",
  plugins: [{
    name: "meep-embedded-assets",
    setup(context) {
      context.onResolve({ filter: /^\.\/generated-assets\.js$/ }, () => ({ path: "assets", namespace: "meep" }));
      context.onLoad({ filter: /^assets$/, namespace: "meep" }, () => ({
        contents: [
          "export const assets = new Map(" + JSON.stringify(assets) + ");",
          "export const compressedCities = " + JSON.stringify(cities) + ";",
          "export const timeZones = " + JSON.stringify(zones) + ";",
        ].join("\n"),
      }));
    },
  }],
});
await mkdir(new URL("dist/.openai/", root), { recursive: true });
await writeFile(new URL("dist/.openai/hosting.json", root), manifest);
