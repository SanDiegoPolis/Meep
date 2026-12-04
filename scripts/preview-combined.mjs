import { createServer } from "node:http";
import { createApp } from "../server/app.js";
import { loadCities } from "../server/cities.js";
import { previewProviders, seedDemo } from "../server/demo.js";
import { openStore } from "../server/store.js";

const port = Number(process.env.AUTH_PREVIEW_PORT || process.env.MEEP_PREVIEW_PORT || 4174);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid preview port");
const host = "127.0.0.1";
const origin = "http://" + host + ":" + port;
const cities = loadCities();
let active = createPreview();

function createPreview() {
  const store = openStore(":memory:", cities.get);
  try {
    seedDemo(store);
    const releaseUrl = "https://github.com/SanDiegoPolis/Meep/releases/tag/v1.3.0";
    const releases = [{ tag: "v1.3.0", notes: ["这是一条用于联合验收的本地更新公告。"], url: releaseUrl }];
    let releaseNumber = 0;
    function pushPreviewRelease() {
      releaseNumber += 1;
      const tag = "v1.3.0-test." + releaseNumber;
      releases.unshift({ tag, notes: ["这是手动推送的第 " + releaseNumber + " 条本地测试公告。"], url: releaseUrl });
      return tag;
    }

    const app = createApp({
      origin, cities, store, preview: true, resetPreviewData, pushPreviewRelease,
      providers: previewProviders(origin), admins: new Set(["qq:preview:a"]), timeZone: "Asia/Shanghai",
      geo: { city: async () => 1796236, country: async () => "CN" },
      releaseFeed: async () => releases,
    });
    return { store, handle: app.listeners("request")[0], inFlight: 0, retired: false };
  } catch (error) {
    store.close();
    throw error;
  }
}

function closeRetiredPreview(preview) {
  if (preview.retired && preview.inFlight === 0) preview.store.close();
}

function resetPreviewData() {
  const previous = active;
  active = createPreview();
  previous.retired = true;
  closeRetiredPreview(previous);
}

const server = createServer((req, res) => {
  const preview = active;
  preview.inFlight++;
  void preview.handle(req, res).finally(() => {
    preview.inFlight--;
    closeRetiredPreview(preview);
  });
});
server.once("close", () => active.store.close());
server.listen(port, host, () => console.log("Meep combined preview: " + origin));
