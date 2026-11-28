import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { createCityCatalog } from "./city-catalog.js";

export function loadCities() {
  const rows = JSON.parse(gunzipSync(readFileSync(new URL("./data/cities.json.gz", import.meta.url))));
  const timeZones = JSON.parse(readFileSync(new URL("./data/timezones.json", import.meta.url), "utf8"));
  return createCityCatalog(rows, timeZones);
}
