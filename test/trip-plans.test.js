import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../server/app.js";
import { loadCities } from "../server/cities.js";
import { openStore } from "../server/store.js";

test("Trip plans move the map pin while saving trips and profile settings independently", async (t) => {
  const origin = "http://127.0.0.1:4173";
  const day = "2026-11-27";
  const now = Date.parse(day + "T04:00:00Z");
  const cities = loadCities();
  const beijing = cities.search("北京")[0].id;
  const shanghai = cities.search("上海")[0].id;
  const nanjing = cities.search("南京")[0].id;
  const store = openStore(":memory:", cities.get);
  const first = store.signIn({ provider: "test", subject: "member", nickname: "测试成员", avatar: null }, null, now, day);
  const second = store.signIn({ provider: "test", subject: "other", nickname: "", avatar: null }, null, now, day);
  const server = createApp({
    store, cities, origin, providers: {}, admins: new Set(),
    timeZone: "Asia/Shanghai", clock: () => now,
    geo: { city: async () => null, country: async () => null },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });

  const base = "http://127.0.0.1:" + server.address().port;
  async function api(path, { token = first, method = "GET", data } = {}) {
    const res = await fetch(base + "/api/" + path, {
      method,
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: "mianji_session=" + (token ?? "") },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return { status: res.status, value: await res.json() };
  }
  const baseRules = [{ kind: "residence", annual: true, start: "01-01", end: "12-31" }];
  const legacyTrip = { kind: "trip", annual: false, city: shanghai, start: day, end: day };
  const profile = { status: "available", residence: beijing, rules: [...baseRules, legacyTrip], nickname: "测试成员" };
  const currentCity = async () => (await api("map", { token: second })).value.members[0].city.id;
  assert.equal((await api("trips", { token: null })).status, 401);
  assert.equal((await api("profile", { method: "PUT", data: profile })).status, 200);
  assert.equal(await currentCity(), shanghai);
  const before = (await api("trips")).value;
  assert.equal(before.trips[0].city.id, shanghai);
  assert.deepEqual((await api("trips", { token: second })).value.trips, []);

  const makeTrip = (plan) => api("trips", { method: "POST", data: { revision: before.revision, plan } });
  assert.equal((await makeTrip({ city: nanjing, start: day, end: "2026-11-26" })).status, 400);
  assert.equal((await makeTrip({ city: null, start: day, end: day })).status, 400);
  const trip = { city: nanjing, start: day, end: day };
  const added = await makeTrip(trip);
  assert.equal(added.status, 200);
  assert.equal(added.value.trips[1].city.id, nanjing);
  assert.equal(await currentCity(), nanjing);
  assert.equal((await makeTrip(trip)).status, 409);

  const baseEdited = await api("profile", {
    method: "PUT", data: { ...profile, rules: undefined, baseRules, nickname: "更新昵称" },
  });
  assert.equal(baseEdited.status, 200);
  assert.deepEqual(baseEdited.value.profile.rules.map(rule => rule.kind), ["residence", "trip", "trip"]);

  const edited = await api("trips", {
    method: "POST",
    data: { revision: added.value.revision, index: 1, plan: { ...trip, start: "2026-12-01", end: "2026-12-02" } },
  });
  assert.equal(edited.status, 200);
  assert.equal(await currentCity(), shanghai);
  assert.equal((await api("profile")).value.profile.nickname, "更新昵称");
  const deleted = await api("trips", {
    method: "DELETE", data: { revision: edited.value.revision, index: 0 },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.value.trips.length, 1);
  assert.equal(await currentCity(), beijing);
});
