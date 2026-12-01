import { Buffer } from "node:buffer";
import { gunzipSync } from "node:zlib";
import { createCityCatalog } from "../server/city-catalog.js";
import { createRequestHandler } from "../server/request-handler.js";
import { createReleaseFeed } from "../server/releases.js";
import { openHostedStore } from "./store.js";
import { assets, compressedCities, timeZones } from "./generated-assets.js";

let catalog;
const latestRelease = createReleaseFeed();

function requestAdapter(request, url) {
  const headers = Object.fromEntries(request.headers);
  headers["x-forwarded-proto"] = url.protocol.slice(0, -1);
  return {
    url: url.href,
    method: request.method,
    headers,
    authAddress: request.headers.get("cf-connecting-ip") ?? undefined,
    location: request.cf,
    async *[Symbol.asyncIterator]() {
      if (!request.body) return;
      for await (const chunk of request.body) yield chunk;
    },
  };
}

function responseAdapter() {
  const headers = new Headers();
  let status = 200;
  let response;
  return {
    setHeader(name, value) {
      headers.set(name, value);
    },
    writeHead(code, values) {
      status = code;
      for (const [name, value] of Object.entries(values)) headers.set(name, value);
    },
    end(body) {
      response = new Response(body ?? null, { status, headers });
    },
    get response() {
      return response;
    },
  };
}

const geo = {
  async city(req) {
    const { latitude, longitude, city, country, regionCode, region } = req.location ?? {};
    const lat = String(latitude ?? "").trim() ? Number(latitude) : NaN;
    const lon = String(longitude ?? "").trim() ? Number(longitude) : NaN;
    const nearest = Number.isFinite(lat) && Number.isFinite(lon) ? catalog.nearest(lat, lon) : null;
    return nearest?.id ?? catalog.detect(city, country, regionCode || region);
  },
  async country(req) {
    return req.location?.country ?? null;
  },
};

export default {
  async fetch(request, env) {
    catalog ??= createCityCatalog(JSON.parse(gunzipSync(Buffer.from(compressedCities, "base64"))), timeZones);
    const url = new URL(request.url);
    const reply = responseAdapter();
    const store = openHostedStore(env.DB, catalog.get);
    const admins = new Set((env.ADMIN_ACCOUNTS ?? "").split(",").map((part) => part.trim()).filter(Boolean));
    const handle = createRequestHandler({
      store, cities: catalog, providers: {}, geo, origin: url.origin, latestRelease,
      timeZone: "Asia/Shanghai", admins, delivery: {}, assets,
    });
    await handle(requestAdapter(request, url), reply);
    return reply.response;
  },
};
