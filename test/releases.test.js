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

test("Announcements are delivered once per account across sessions and server restarts", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "meep-releases-"));
  const origin = "http://127.0.0.1";
  const cities = loadCities();
  const announcement = { tag: "v1.2.0", notes: ["更新内容"], url: "https://github.com/SanDiegoPolis/Meep/releases/tag/v1.2.0" };
  let current = announcement;
  let server;
  let store;

  async function start() {
    store = openStore(join(directory, "test.sqlite"), cities.get);
    server = createApp({
      store, cities, origin, demo: true, timeZone: "Asia/Shanghai",
      providers: {}, geo: {}, admins: new Set(), latestRelease: async () => current,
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
    return (await response.json()).release;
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
  assert.deepEqual(results.filter(Boolean), [announcement]);
  const other = await login("admin");
  assert.deepEqual(await claim(other), announcement);

  await stop();
  await start();
  assert.equal(await claim(await login("member")), null);
  current = { ...announcement, notes: ["同一版本更新说明"] };
  assert.equal(await claim(second), null);
  current = { ...announcement, tag: "v1.3.0" };
  assert.deepEqual(await claim(second), current);
  assert.deepEqual(await claim(other), current);
  assert.equal(await claim(second), null);
});

test("The GitHub feed refreshes cached releases and continues during a temporary failure", async () => {
  let now = 10;
  let status = 200;
  let tag = "v1.2.0";
  const calls = [];
  const latest = createReleaseFeed({
    clock: () => now,
    request: async (url, { headers }) => {
      assert.equal(url, "https://api.github.com/repos/SanDiegoPolis/Meep/releases/latest");
      calls.push(headers["If-None-Match"]);
      if (status !== 200) return new Response(null, { status });
      return Response.json({ tag_name: tag, body: "### 更新\r\n- 第一条\r\n- 第二条" }, { headers: { ETag: '"a"' } });
    },
  });

  assert.deepEqual(await latest(), {
    tag, notes: ["第一条", "第二条"], url: "https://github.com/SanDiegoPolis/Meep/releases/tag/v1.2.0",
  });
  await latest();
  assert.equal(calls.length, 1);
  now += 300_000;
  status = 304;
  assert.equal((await latest()).tag, tag);
  assert.deepEqual(calls, [undefined, '"a"']);
  now += 300_000;
  status = 503;
  assert.equal((await latest()).tag, tag);
  now += 60_000;
  status = 200;
  tag = "v1.3.0";
  assert.equal((await latest()).tag, tag);
});
