import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequestHandler } from "./request-handler.js";
import { staticFiles } from "./static-files.js";

export function createApp(options) {
  const assets = new Map(Object.entries(staticFiles).map(([path, [file, type]]) => [
    path, { type, data: readFileSync(new URL("../public/" + file, import.meta.url)) },
  ]));
  return createServer(createRequestHandler({ ...options, assets }));
}
