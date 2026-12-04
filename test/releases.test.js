import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../server/app.js";
import { loadCities } from "../server/cities.js";
import { createReleaseFeed } from "../server/releases.js";
import { openStore } from "../server/store.js";

test("Missed releases are delivered newest first in one batch per account across sessions and restarts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "meep-releases-"));
  const origin = "http://127.0.0.1";
  const cities = loadCities();
  const announcement = { tag: "v1.2.0", notes: ["更新内容"], url: "https://github.com/SanDiegoPolis/Meep/releases/tag/v1.2.0" };
  const older = { ...announcement, tag: "v1.1.0" };
  let current = [announcement, older];
  let server;
  let store;

  async function start() {
    store = openStore(join(directory, "test.sqlite"), cities.get);
    server = createApp({
      store, cities, origin, demo: true, timeZone: "Asia/Shanghai",
      providers: {}, geo: {}, admins: new Set(), releaseFeed: async () => current,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }

  async function stop() {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    store?.close();
    store = undefined;
  }

  async function post(path, cookie, body) {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (body) headers["Content-Type"] = "application/json";
    return fetch(origin + ":" + server.address().port + "/api/" + path, {
      method: "POST", headers, body: JSON.stringify(body),
    });
  }

  async function login(account) {
    const response = await post("demo", undefined, { account });
    assert.equal(response.status, 200);
    return response.headers.getSetCookie()[0].split(";")[0];
  }

  async function claim(cookie) {
    const response = await post("releases/announcement", cookie);
    assert.equal(response.status, 200);
    return (await response.json()).releases;
  }

  t.after(async () => {
    await stop();
    rmSync(directory, { recursive: true, force: true });
  });
  await start();
  assert.equal((await post("releases/announcement")).status, 401);
  const first = await login("member");
  const second = await login("member");
  const results = await Promise.all([claim(first), claim(second)]);
  assert.deepEqual(results.filter((batch) => batch.length), [[announcement]]);
  const other = await login("admin");
  assert.deepEqual(await claim(other), [announcement]);

  await stop();
  await start();
  assert.deepEqual(await claim(await login("member")), []);
  current = [{ ...announcement, notes: ["同一版本更新说明"] }, older];
  assert.deepEqual(await claim(second), []);
  const missed = ["v1.5.0", "v1.4.0", "v1.3.0"].map((tag) => ({ ...announcement, tag }));
  current = [...missed, ...current];
  const simultaneous = await Promise.all([claim(first), claim(second)]);
  assert.deepEqual(simultaneous.filter((batch) => batch.length), [missed]);
  assert.deepEqual(await claim(other), missed);
  assert.deepEqual(await claim(second), []);
  await stop();
  await start();
  assert.deepEqual(await claim(await login("member")), []);
});

test("The GitHub feed refreshes cached releases and continues during a temporary failure", async () => {
  let now = 10;
  let status = 200;
  let tag = "v1.2.0";
  const calls = [];
  const latest = createReleaseFeed({
    clock: () => now,
    request: async (url, { headers }) => {
      assert.equal(url, "https://api.github.com/repos/SanDiegoPolis/Meep/releases?per_page=100&page=1");
      calls.push(headers["If-None-Match"]);
      if (status !== 200) return new Response(null, { status });
      return Response.json([{ tag_name: tag, body: "### 更新\r\n- 第一条\r\n- 第二条" }], { headers: { ETag: '"a"' } });
    },
  });

  assert.deepEqual(await latest(), [{
    tag, notes: ["第一条", "第二条"], url: "https://github.com/SanDiegoPolis/Meep/releases/tag/v1.2.0",
  }]);
  await latest();
  assert.equal(calls.length, 1);
  now += 300_000;
  status = 304;
  assert.equal((await latest())[0].tag, tag);
  assert.deepEqual(calls, [undefined, '"a"']);
  now += 300_000;
  status = 503;
  assert.equal((await latest())[0].tag, tag);
  now += 60_000;
  status = 200;
  tag = "v1.3.0";
  assert.equal((await latest())[0].tag, tag);
});

test("The feed follows release pagination, orders published releases, and excludes drafts and prereleases", async () => {
  const endpoint = "https://api.github.com/repos/SanDiegoPolis/Meep/releases";
  const seenPages = [];
  const published = (tag_name, published_at, extra) => ({ tag_name, published_at, ...extra });
  const old = published("v1.1.0", "2026-11-20T10:00:00Z");
  const middle = published("v1.2.0", "2026-11-24T10:00:00Z");
  const newer = published("v1.3.0", "2026-11-25T10:00:00Z");
  const feed = createReleaseFeed({
    request: async (url) => {
      const page = new URL(url).searchParams.get("page");
      seenPages.push(page);
      if (page === "1") return Response.json([
        middle,
        published("unpublished", "2026-11-26T10:00:00Z", { draft: true }),
        published("preview", "2026-11-26T10:00:00Z", { prerelease: true }),
      ], { headers: { Link: "<" + endpoint + '?per_page=100&page=2>; rel="next"' } });
      assert.equal(url, endpoint + "?per_page=100&page=2");
      return Response.json([old, newer, middle]);
    },
  });

  const [first, second] = await Promise.all([feed(), feed()]);
  assert.deepEqual(first.map(({ tag }) => tag), ["v1.3.0", "v1.2.0", "v1.1.0"]);
  assert.deepEqual(second, first);
  assert.deepEqual(seenPages, ["1", "2"]);
});
