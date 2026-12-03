import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { countryCamera, mapFit, moveCamera, screenPoint } from "../public/map-view.js";
import { createApp } from "../server/app.js";
import { loadCities } from "../server/cities.js";
import { createGeoDetector } from "../server/geoip.js";
import { calendar, isDay, mapCity, nextTripPeriod, scheduledCity } from "../server/location.js";
import { createProviders } from "../server/oauth.js";
import { defaultSettings, fields, initialProfile, validateProfile } from "../server/profile.js";
import { openStore } from "../server/store.js";

const cities = loadCities();
const shanghai = 1796236;
const nanjing = 1799962;
const hangzhou = 1808926;
const beijing = 1816670;
const day = 24 * 60 * 60 * 1000;

test("city lookup prefers the city over another locality's alias", () => {
  assert.equal(cities.detect("Shanghai", "CN", "SH"), shanghai);
  assert.equal(cities.search("南京")[0].id, nanjing);
  assert.equal(cities.detect("Springfield", "US"), null);
  assert.equal(cities.detect("Springfield", "US", "IL"), 4250542);
});

test("Chinese city labels use simplified characters and can be found by pinyin", () => {
  for (const query of ["常熟", "常熟市", "Changshu", "cháng shú"]) {
    const city = cities.search(query)[0];
    assert.equal(city.id, 7283386, query);
    assert.equal(city.name, "常熟", query);
  }
  assert.equal(cities.search("臺中")[0].name, "台中");
  assert.equal(cities.search("Changsu")[0].cc, "KR");
});

test("World capitals and large cities display Chinese names and retain their original search names", () => {
  for (const [original, localized, country] of [
    ["Tallinn", "塔林", "EE"],
    ["Seattle", "西雅图", "US"],
    ["Miami", "迈阿密", "US"],
    ["Vienna", "维也纳", "AT"],
    ["Tarawa", "塔拉瓦", "KI"],
  ]) {
    const city = cities.search(original).find(({ cc }) => cc === country);
    assert.equal(city.name, localized);
    assert.equal(cities.search(localized)[0].id, city.id);
  }
});

test("Domestic city search excludes streets while old locations resolve to their cities", () => {
  assert.deepEqual(cities.search("孝陵卫"), []);
  assert.deepEqual(cities.search("Xiaolingwei"), []);
  assert.equal(cities.get(1790100).id, nanjing);
  assert.equal(cities.detect("孝陵卫", "CN", "JS"), nanjing);
  assert.equal(cities.nearest(32.03244, 118.854).id, nanjing);
  assert.equal(cities.search("Changshu")[0].name, "常熟");
});

test("Saved street locations and trips use the same canonical city after sign-in", (t) => {
  const store = openStore(":memory:", cities.get);
  t.after(store.close);
  const street = 1790100;
  const day = "2026-11-29";
  const now = Date.parse(day + "T04:00:00Z");
  const profile = { ...initialProfile(), home: street, residence: street,
    rules: [
      { kind: "home", annual: true, start: "01-01", end: "12-31" },
      { kind: "trip", annual: false, start: "2026-12-01", end: "2026-12-02", city: street },
    ],
  };
  store.seedDemo("on-street", profile, street);
  const token = store.signIn({ provider: "demo", subject: "on-street" }, nanjing, now, day);
  const context = store.getSession(token, now);
  assert.equal(context.account.profile.home, nanjing);
  assert.equal(context.account.profile.residence, nanjing);
  assert.equal(context.account.profile.rules[1].city, nanjing);
  assert.equal(context.account.last_login_city, nanjing);
  assert.equal(store.prompt(context, day, now), null);
});

test("location headers are accepted only from a configured proxy and do not require a city for the map view", async () => {
  const geo = createGeoDetector({ TRUST_PROXY: "127.0.0.1" }, cities);
  const headers = { "cf-ipcity": "Shanghai", "cf-ipcountry": "CN", "cf-region-code": "SH" };
  const untrusted = { socket: { remoteAddress: "203.0.113.42" }, headers };
  const trusted = { socket: { remoteAddress: "::ffff:127.0.0.1" }, headers };
  assert.equal(await geo.city(untrusted), null);
  assert.equal(await geo.country(untrusted), null);
  assert.equal(await geo.city(trusted), shanghai);
  assert.equal(await geo.country({ ...trusted, headers: { "cf-ipcountry": "JP" } }), "JP");
});

test("trusted proxies match equivalent IP literals without ignoring IPv6 scopes", async () => {
  const geo = createGeoDetector({
    TRUST_PROXY: "2001:0DB8:0:0:0:0:0:000A, ::ffff:c000:201, FE80:0:0:0:0:0:0:1%4, invalid",
  }, cities);
  const headers = { "cf-ipcity": "Shanghai", "cf-ipcountry": "CN", "cf-region-code": "SH" };
  for (const remoteAddress of ["2001:db8::a", "192.0.2.1", "::ffff:192.0.2.1", "fe80::1%4"]) {
    assert.equal(await geo.city({ socket: { remoteAddress }, headers }), shanghai, remoteAddress);
  }
  for (const remoteAddress of ["2001:db8::b", "192.0.2.2", "fe80::1%5", "fe80::1", "invalid"]) {
    assert.equal(await geo.country({ socket: { remoteAddress }, headers }), null, remoteAddress);
  }
});

test("zoom keeps its anchor and a country's view can span the date line", () => {
  const camera = countryCamera(cities.countryView("CN"));
  const city = cities.get(shanghai);
  const anchor = screenPoint(camera, city);
  const zoomed = moveCamera(camera, camera.zoom * 2, anchor);
  const point = screenPoint(zoomed, city);
  assert.ok(camera.zoom > 1 && zoomed.zoom > camera.zoom);
  assert.ok(Math.abs(point.x - anchor.x) < 1e-9 && Math.abs(point.y - anchor.y) < 1e-9);

  const fiji = countryCamera(cities.countryView("FJ"));
  const west = screenPoint(fiji, { lat: -17.7, lon: 179 });
  const east = screenPoint(fiji, { lat: -17.7, lon: -179 });
  assert.ok(west.x > 0 && west.x < east.x && east.x < 1);
});

test("portrait and landscape map views preserve the basemap ratio and align pins with zoom", () => {
  for (const [width, height] of [[366, 408], [808, 214]]) {
    const fit = mapFit(width, height);
    assert.ok(Math.abs(width * fit.x / (height * fit.y) - 1000 / 420) < 1e-9);
    const china = cities.countryView("CN");
    const camera = countryCamera(china, fit);
    const city = cities.get(shanghai);
    const anchor = screenPoint(camera, city, fit);
    const destination = { x: anchor.x - .03, y: anchor.y + .02 };
    const next = moveCamera(camera, camera.zoom * 1.5, anchor, destination, fit);
    const point = screenPoint(next, city, fit);
    assert.ok(camera.zoom > 1 && next.zoom > camera.zoom);
    assert.ok(Math.abs(point.x - destination.x) < 1e-9 && Math.abs(point.y - destination.y) < 1e-9);
    for (const { lon, lat } of [{ lon: china.west, lat: china.south }, { lon: china.east, lat: china.north }]) {
      const edge = screenPoint(camera, { lat, lon }, fit);
      assert.ok(edge.x > 0 && edge.x < 1 && edge.y > 0 && edge.y < 1);
    }
  }
});

test("trip, specific dates, annual ranges and login cities have deterministic precedence", () => {
  const profile = {
    home: beijing, residence: shanghai,
    rules: [
      { kind: "home", annual: true, start: "12-20", end: "01-10" },
      { kind: "residence", annual: false, start: "2026-12-24", end: "2026-12-26" },
      { kind: "trip", annual: false, start: "2026-12-25", end: "2026-12-25", city: hangzhou },
      { kind: "trip", annual: false, start: "2026-12-25", end: "2026-12-25", city: nanjing },
    ],
  };
  assert.equal(calendar("Asia/Shanghai")(Date.parse("2026-12-19T16:00:00Z")), "2026-12-20");
  assert.equal(isDay("2026-02-29"), false);
  assert.equal(scheduledCity(profile, "2026-12-19"), null);
  assert.equal(scheduledCity(profile, "2026-12-20"), beijing);
  assert.equal(scheduledCity(profile, "2026-12-25"), nanjing);
  assert.equal(scheduledCity(profile, "2026-12-26"), shanghai);
  assert.equal(scheduledCity(profile, "2027-01-10"), beijing);
  assert.equal(scheduledCity(profile, "2027-01-11"), null);
  assert.equal(mapCity({ profile, last_login_city: hangzhou }, "2027-01-11", 0), hangzhou);
  assert.equal(mapCity({ profile }, "2026-12-25", 0, (id) => id === hangzhou), hangzhou);
});

test("Home and residence each accept one annual schedule without losing legacy schedules", () => {
  const base = { ...initialProfile(), home: beijing, residence: shanghai };
  const annual = { annual: true, start: "01-01", end: "03-01" };
  const once = { annual: false, start: "2026-12-24", end: "2026-12-26" };
  const home = { ...annual, kind: "home" };
  const residence = { kind: "residence", annual: true, start: "12-20", end: "01-10" };
  const trips = [nanjing, hangzhou].map(city => ({ ...once, kind: "trip", city }));
  const validate = (rules, previous = base) => validateProfile({ ...base, rules }, cities, previous, defaultSettings);

  assert.deepEqual(validate([home, residence, ...trips]).rules, [home, residence, ...trips]);
  assert.throws(() => validate([home, residence, { ...trips[0], city: null }]),
    /请为「外出计划 1」选择外出城市/);
  assert.throws(() => validate([home, trips[0], residence, { ...trips[1], end: "invalid" }]),
    /请为「外出计划 2」填写有效的起止日期/);
  assert.throws(() => validate([home, { ...home, end: "04-01" }]), /老家最多设置一个时段/);
  assert.throws(() => validate([residence, { ...residence, end: "01-19" }]), /常驻地最多设置一个时段/);
  const legacyOnce = { ...once, kind: "residence" };
  assert.throws(() => validate([legacyOnce]), /常驻地的时段每年重复/);
  assert.throws(() => validate([{ ...once, kind: "home" }]), /老家的时段每年重复/);
  const legacy = { ...base, rules: [home, { ...home, end: "04-01" }, legacyOnce] };
  assert.deepEqual(validate(legacy.rules, legacy).rules, legacy.rules);
  assert.throws(() => validate([home, { ...home, end: "05-01" }], legacy), /老家最多设置一个时段/);
  assert.deepEqual(validate([legacy.rules[1]], legacy).rules, [legacy.rules[1]]);
  assert.deepEqual(validate([legacyOnce], legacy).rules, [legacyOnce]);
});

test("Lunar home dates use regular months and residence follows their complement", () => {
  const base = { ...initialProfile(), home: beijing, residence: shanghai };
  const home = { kind: "home", annual: true, calendar: "lunar", start: "12-30", end: "01-03" };
  const residence = { kind: "residence", annual: true, outsideHome: true };
  const validate = (rules) => validateProfile({ ...base, baseRules: rules }, cities, base, defaultSettings);
  const profile = validate([residence, home]);
  assert.deepEqual(profile.rules, [residence, home]);
  for (const day of ["2026-02-16", "2027-02-05", "2027-02-06", "2027-02-08"]) {
    assert.equal(scheduledCity(profile, day), beijing);
  }
  assert.equal(scheduledCity(profile, "2027-02-04"), shanghai);
  assert.equal(scheduledCity(profile, "2027-02-09"), shanghai);
  const regularSixth = validate([residence, { ...home, start: "06-01", end: "06-30" }]);
  assert.equal(scheduledCity(regularSixth, "2025-06-25"), beijing);
  assert.equal(scheduledCity(regularSixth, "2025-07-25"), shanghai);
  const crossing = validate([residence, { ...home, start: "06-30", end: "07-01" }]);
  assert.equal(scheduledCity(crossing, "2025-07-25"), beijing);
  assert.throws(() => validate([residence]), /请先设置老家时段/);
  assert.throws(() => validate([{ ...home, start: "02-31" }]), /有效的起止日期/);
  const lunarResidence = { ...home, kind: "residence", start: "01-01", end: "01-03" };
  const independent = validate([lunarResidence]);
  assert.deepEqual(independent.rules, [lunarResidence]);
  assert.equal(scheduledCity(independent, "2027-02-06"), shanghai);
  assert.equal(scheduledCity(independent, "2027-02-09"), null);
  assert.throws(() => validate([{ ...lunarResidence, outsideHome: true }]), /单独选择农历/);
});

test("Annual trips repeat across New Year and return real upcoming dates", () => {
  const trip = { kind: "trip", annual: true, city: nanjing, start: "12-30", end: "01-03" };
  assert.deepEqual(nextTripPeriod(trip, "2026-11-29"), { start: "2026-12-30", end: "2027-01-03" });
  assert.deepEqual(nextTripPeriod(trip, "2026-12-31"), { start: "2027-12-30", end: "2028-01-03" });
  assert.equal(scheduledCity({ rules: [trip] }, "2027-01-02"), nanjing);
  assert.equal(scheduledCity({ rules: [trip] }, "2027-01-04"), null);
  const leapDay = { ...trip, start: "02-29", end: "02-29" };
  assert.deepEqual(nextTripPeriod(leapDay, "2096-03-01"), { start: "2104-02-29", end: "2104-02-29" });
});

test("OAuth sessions, per-field visibility, and temporary city changes work through the API", async (t) => {
  const site = "https://atlas.example";
  const unavailableCities = new Set();
  const catalog = { ...cities, get: (id) => unavailableCities.has(id) ? null : cities.get(id) };
  const store = openStore(":memory:", catalog.get);
  let now = Date.parse("2026-11-07T02:00:00Z");
  let detectedCity = shanghai;
  let ipCountry = null;
  let challenge;
  let qqSubject = "mock-admin";
  const qqAvatarUrl = "https://q.qlogo.cn/qqapp/100/example/100";
  const providers = createProviders({
    QQ_CLIENT_ID: "100", QQ_CLIENT_SECRET: "test-only",
    MUA_CLIENT_ID: "200", MUA_CLIENT_SECRET: "test-only", MUA_PKCE: "1",
  }, async (input, init) => {
    const url = new URL(input);
    switch (url.pathname) {
      case "/oauth2.0/token":
        assert.equal(url.searchParams.get("redirect_uri"), site + "/auth/qq/callback");
        return new Response("access_token=qq-mock-token&expires_in=60");
      case "/oauth2.0/me":
        return new Response("callback(" + JSON.stringify({ client_id: "100", openid: qqSubject }) + ");");
      case "/user/get_user_info":
        assert.equal(url.searchParams.get("openid"), qqSubject);
        return Response.json({ ret: 0, nickname: "管理员", figureurl_qq_2: qqAvatarUrl.replace("https:", "http:") });
      case "/api/union/oauth2/token":
        assert.equal(init.method, "POST");
        assert.equal(init.body.get("redirect_uri"), site + "/auth/mua/callback");
        assert.equal(createHash("sha256").update(init.body.get("code_verifier")).digest("base64url"), challenge);
        return Response.json({ access_token: "mua-mock-token" });
      case "/api/union/oauth2/user":
        assert.equal(init.headers.Authorization, "Bearer mua-mock-token");
        return Response.json({ sub: "MUA:42", nickname: "成员", email: "member@example.test" });
      default:
        throw new Error("Unexpected mocked OAuth request");
    }
  });
  const server = createApp({
    store, cities: catalog, providers, geo: { city: async () => detectedCity, country: async () => ipCountry },
    origin: site, timeZone: "Asia/Shanghai", legacyLogin: true,
    admins: new Set(["qq:mock-admin"]), clock: () => now,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;

  const api = async (path, cookie, method = "GET", payload, origin = site, contentType = "application/json") => {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (payload !== undefined) headers["Content-Type"] = contentType;
    const response = await fetch(base + "/api/" + path, { method, headers, body: JSON.stringify(payload) });
    return { status: response.status, value: await response.json() };
  };
  const oauth = (path, cookie) => fetch(base + path, {
    redirect: "manual", headers: cookie ? { Cookie: cookie } : {},
  });
  const registered = new Set();
  const login = async (provider, verifyState = false) => {
    const start = await oauth("/auth/" + provider + "/start");
    const browserCookie = start.headers.getSetCookie()[0].split(";")[0];
    const target = new URL(start.headers.get("location"));
    assert.equal(target.href.split("?")[0], provider === "qq" ? "https://graph.qq.com/oauth2.0/authorize"
      : "https://skin.mualliance.ltd/api/union/oauth2/authorize");
    challenge = target.searchParams.get("code_challenge");
    const callback = "/auth/" + provider + "/callback?code=mock&state=" + target.searchParams.get("state");
    if (verifyState) assert.equal((await oauth(callback)).headers.get("location"), "/?login=expired");
    const finished = await oauth(callback, browserCookie);
    assert.equal(finished.headers.get("location"), registered.has(provider) ? "/" : "/?welcome=1#profile");
    registered.add(provider);
    assert.match(finished.headers.getSetCookie()[0], /HttpOnly.*Secure/);
    if (verifyState) {
      assert.equal((await oauth(callback, browserCookie)).headers.get("location"), "/?login=expired");
    }
    return finished.headers.getSetCookie()[0].split(";")[0];
  };

  assert.equal((await api("map")).status, 401);
  assert.equal((await api("cities/detected")).status, 401);
  assert.equal((await api("cities/detected", undefined, "POST", { lat: 31.22, lon: 121.46 })).status, 401);
  assert.equal((await api("session?zone=Europe%2FParis")).value.mapCountry.code, "FR");
  assert.equal((await api("session?zone=US%2FPacific")).value.mapCountry?.code, "US");
  assert.equal((await api("session?zone=UTC")).value.mapCountry, null);
  assert.equal((await api("session?zone=not-a-time-zone")).value.mapCountry, null);
  const admin = await login("qq", true);
  let member = await login("mua");
  assert.equal((await api("profile", member)).value.accountKey, "mua:MUA:42");
  assert.equal((await api("session", admin)).value.viewer.avatar, qqAvatarUrl);
  assert.equal((await api("session?zone=Europe%2FParis", member)).value.mapCountry.code, "CN");
  ipCountry = "JP";
  assert.equal((await api("session?zone=Europe%2FParis", member)).value.mapCountry.code, "JP");
  assert.equal((await api("map", member)).value.cityOverview.countryView.code, "CN");
  ipCountry = null;
  const memberId = (await api("session", member)).value.viewer.id;
  const getPin = async () => (await api("map", admin)).value.members.find(({ id }) => id === memberId);
  assert.equal((await getPin()).status, "hidden");
  assert.deepEqual((await api("map", member)).value.members, []);
  assert.equal((await api("admin", member)).status, 403);
  const originalSettings = (await api("admin", admin)).value;
  assert.equal(originalSettings.overrideDays, 2);
  const legacyVisibility = { ...originalSettings.visibility };
  delete legacyVisibility.clubName;
  store.saveSettings({ ...originalSettings, visibility: legacyVisibility });
  assert.equal((await api("admin", admin)).value.visibility.clubName, true);
  const suppressedName = { ...originalSettings, visibility: { ...originalSettings.visibility, clubName: false } };
  assert.equal((await api("admin", admin, "PUT", suppressedName)).value.visibility.clubName, false);
  assert.equal((await api("admin", admin, "PUT", { ...originalSettings, visibility: legacyVisibility })).value.visibility.clubName, false);
  originalSettings.visibility.qq = true;
  assert.equal((await api("admin", admin, "PUT", originalSettings)).status, 200);

  const profile = Object.fromEntries(fields.map(({ key }) => [key, "示例-" + key]));
  Object.assign(profile, { status: "busy", home: beijing, residence: nanjing, rules: [] });
  const jsonWithParameters = "Application/JSON ; Charset=UTF-8";
  assert.equal((await api("profile", member, "PUT", profile, "https://other.example", jsonWithParameters)).status, 403);
  assert.equal((await api("profile", member, "PUT", profile, site, "text/plain")).status, 415);
  assert.equal((await api("profile", member, "PUT", profile, site, "application/jsonp")).status, 415);
  assert.equal((await api("profile", member, "PUT", profile, site, jsonWithParameters)).status, 200);
  const initial = await getPin();
  assert.equal((await api("cities/detected", member)).value.city.id, shanghai);
  detectedCity = null;
  assert.deepEqual((await api("cities/detected", member)).value, { city: null });
  const atShanghai = { lat: 31.22, lon: 121.46 };
  const fromBrowser = await api("cities/detected", member, "POST", atShanghai);
  assert.equal(fromBrowser.status, 200);
  assert.equal(fromBrowser.value.city.id, shanghai);
  assert.equal((await api("cities/detected", member, "POST", { lat: 91, lon: 0 })).status, 400);
  assert.deepEqual((await api("cities/detected", member, "POST", { lat: 0, lon: 0 })).value, { city: null });
  assert.equal((await api("cities/detected", member, "POST", atShanghai, "https://elsewhere.example")).status, 403);
  detectedCity = shanghai;
  const storedLocation = (await api("profile", member)).value.profile;
  assert.equal(storedLocation.home.id, beijing);
  assert.equal(storedLocation.residence.id, nanjing);
  assert.equal(initial.city.id, shanghai);
  assert.equal(initial.status, "busy");
  assert.equal(initial.nickname, profile.nickname);
  assert.equal(initial.clubName, profile.clubName);
  assert.equal(initial.clubRole, profile.clubRole);
  assert.equal(initial.pastRole, undefined);
  assert.equal((await api("profile", member, "PUT", { ...profile, roleKind: "pastRole", pastRole: "前社长" })).status, 200);
  const historical = await getPin();
  assert.equal(historical.clubRole, undefined);
  assert.equal(historical.pastRole, "前社长");
  const roleProfile = (await api("profile", member)).value.profile;
  assert.equal(roleProfile.roleKind, "pastRole");
  assert.equal(roleProfile.clubRole, profile.clubRole);
  assert.equal((await api("profile", member, "PUT", { ...profile, roleKind: "invalid" })).status, 400);
  const hiddenHistory = { ...originalSettings, visibility: { ...originalSettings.visibility, pastRole: false } };
  assert.equal((await api("admin", admin, "PUT", hiddenHistory)).status, 200);
  const hiddenRole = await getPin();
  assert.equal(hiddenRole.clubRole, undefined);
  assert.equal(hiddenRole.pastRole, undefined);
  assert.equal((await api("admin", admin, "PUT", originalSettings)).status, 200);
  assert.equal(initial.qq, undefined);
  assert.equal(initial.wechat, undefined);
  assert.equal(initial.rules, undefined);

  const avatarUpload = [
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAx",
    "NDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy",
    "MjIyMjIyMjL/wAARCAAPABQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUF",
    "BAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW",
    "V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi",
    "4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAEC",
    "AxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm",
    "Z2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq",
    "8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDZtLdJ9+4sNuMYqz/Z8X95/wAx/hVS2ufs+75N27HfFT/2j/0y/wDHv/rVy5xQ4gnjZywT",
    "fs9Le9FdFfd33ua4GplkcPFYi3PrfR935dijRRRX3B88f//Z",
  ].join("");
  assert.equal((await api("profile", member, "PUT", { ...profile, avatarUpload: "PHN2Zz4=" })).status, 400);
  const uploaded = await api("profile", member, "PUT", { ...profile, avatarUpload });
  assert.equal(uploaded.status, 200);
  const avatarPath = uploaded.value.avatar;
  const readAvatar = (cookie) => fetch(base + avatarPath, { headers: cookie ? { Cookie: cookie } : {} });
  assert.match(avatarPath, /^\/api\/avatars\//);
  assert.equal((await getPin()).avatar, avatarPath);
  const image = await readAvatar(admin);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), avatarUpload);
  assert.equal((await readAvatar()).status, 401);
  const ordinaryToken = store.signIn({ provider: "test", subject: "viewer", avatar: null }, null, now, calendar("Asia/Shanghai")(now));
  const ordinary = "__Host-mianji_session=" + ordinaryToken;
  assert.equal((await api("profile", member, "PUT", { ...profile, status: "hidden" })).status, 200);
  assert.equal((await getPin()).status, "hidden");
  assert.equal((await readAvatar(admin)).status, 200);
  assert.equal((await readAvatar(ordinary)).status, 404);
  assert(!(await api("map", ordinary)).value.members.some(({ id }) => id === memberId));
  assert.equal((await api("profile", member, "PUT", profile)).status, 200);
  member = await login("mua");
  assert.equal((await api("session", member)).value.viewer.avatar, avatarPath);

  const visibility = { avatar: false, school: false, home: false, residence: false, status: false, qq: true };
  assert.equal((await api("profile", member, "PUT", { ...profile, visibility })).status, 200);
  const privateFields = await getPin();
  for (const key of ["avatar", "school", "home", "residence"]) {
    assert.equal(Object.hasOwn(privateFields, key), false);
  }
  assert.equal(privateFields.status, "busy");
  assert.equal(privateFields.qq, profile.qq);
  assert.equal(privateFields.nickname, profile.nickname);
  assert.equal(privateFields.city.id, shanghai);
  assert.equal((await api("profile", member)).value.profile.home.id, beijing);
  assert.equal((await readAvatar(admin)).status, 404);
  assert.equal((await readAvatar(member)).status, 200);

  const syncQQ = async (requester, callbackSession) => {
    const start = await fetch(base + "/api/avatar/qq/start", { method: "POST", headers: { Cookie: requester, Origin: site } });
    const browser = start.headers.getSetCookie()[0].split(";")[0];
    const target = new URL((await start.json()).url);
    assert.equal(target.searchParams.get("scope"), "get_user_info");
    const callback = "/auth/qq/callback?code=mock&state=" + target.searchParams.get("state");
    const response = await oauth(callback, browser + "; " + callbackSession);
    assert.deepEqual(response.headers.getSetCookie(), []);
    return response.headers.get("location");
  };
  assert.equal((await api("avatar/qq/start", member, "POST", undefined, "https://other.example")).status, 403);
  assert.equal(await syncQQ(member, admin), "/?qqAvatar=expired#profile");
  qqSubject = "another-qq";
  assert.equal(await syncQQ(admin, admin), "/?qqAvatar=mismatch#profile");
  assert.equal(await syncQQ(member, member), "/?qqAvatar=ok#profile");
  assert.equal((await api("profile", member)).value.accountKey, "mua:MUA:42");
  assert.equal((await api("profile", member)).value.avatar, qqAvatarUrl);
  assert.equal((await getPin()).avatar, undefined);
  assert.equal((await readAvatar(member)).status, 404);
  qqSubject = "mock-admin";

  const settings = { visibility: Object.fromEntries(fields.map(({ key }) => [key, false])), overrideDays: 3 };
  assert.equal((await api("admin", admin, "PUT", settings)).status, 200);
  const filtered = await getPin();
  for (const { key } of fields) assert.equal(Object.hasOwn(filtered, key), false);
  profile.rules = [{ kind: "residence", annual: true, start: "01-01", end: "12-31" }];
  const hiddenFieldEdit = { ...profile, qq: "试图覆盖隐藏的 QQ 号", visibility: { qq: false } };
  delete hiddenFieldEdit.school;
  assert.equal((await api("profile", member, "PUT", hiddenFieldEdit)).status, 200);
  assert.equal((await api("profile", member)).value.profile.qq, profile.qq);
  assert.equal((await api("profile", member)).value.profile.school, profile.school);
  assert.equal((await api("profile", member)).value.profile.visibility.school, false);
  settings.visibility.qq = true;
  assert.equal((await api("admin", admin, "PUT", settings)).status, 200);
  assert.equal((await getPin()).qq, profile.qq);
  assert.equal((await getPin()).city.id, nanjing);
  assert.equal((await api("profile", member, "PUT", { ...profile, visibility: { qq: false } })).status, 200);
  assert.equal((await getPin()).qq, undefined);
  assert.equal((await api("profile", member, "PUT", { ...profile, visibility: { qq: "true" } })).status, 400);

  member = await login("mua");
  assert.equal((await api("session", member)).value.prompt.observed.id, shanghai);
  assert.equal((await api("session", member)).value.prompt.expected.id, nanjing);
  assert.equal((await api("prompt", member, "POST", { accepted: false })).status, 200);
  assert.equal((await getPin()).city.id, nanjing);
  const older = await login("mua");
  member = await login("mua");
  assert.equal((await api("prompt", older, "POST", { accepted: true })).status, 409);
  assert.equal((await api("prompt", member, "POST", { accepted: true })).status, 200);
  assert.equal((await api("profile", member)).value.override.expiresAt, now + 3 * day);
  assert.equal((await api("prompt", member, "POST", { accepted: true })).status, 409);
  settings.overrideDays = 1;
  await api("admin", admin, "PUT", settings);
  now += 3 * day - 1;
  assert.equal((await getPin()).city.id, shanghai);
  unavailableCities.add(shanghai);
  assert.equal((await getPin())?.city.id, nanjing);
  assert.equal((await api("profile", member)).value.override, null);
  unavailableCities.clear();
  now += 1;
  assert.equal((await getPin()).city.id, nanjing);

  profile.rules.push({ kind: "trip", annual: false, start: "2026-11-10", end: "2026-11-10", city: hangzhou });
  assert.equal((await api("profile", member, "PUT", profile)).status, 200);
  assert.equal((await getPin()).city.id, hangzhou);
  unavailableCities.add(hangzhou);
  assert.equal((await getPin())?.city.id, nanjing);
  member = await login("mua");
  assert.equal((await api("session", member)).value.prompt?.expected?.id, nanjing);
  unavailableCities.add(shanghai);
  assert.equal((await api("session", member)).value.prompt, null);
  assert.equal((await api("prompt", member, "POST", { accepted: true })).status, 409);
  unavailableCities.delete(shanghai);
  unavailableCities.add(nanjing);
  assert.equal((await getPin())?.city.id, shanghai);
  detectedCity = hangzhou;
  member = await login("mua");
  assert.equal((await getPin())?.city.id, shanghai);
  unavailableCities.add(shanghai);
  assert.equal((await getPin())?.city.id, beijing);
  unavailableCities.clear();
  assert.equal((await getPin()).city.id, hangzhou);
  assert.deepEqual((await api("admin", admin)).value, settings);

  settings.visibility.nickname = true;
  assert.equal((await api("admin", admin, "PUT", settings)).status, 200);
  profile.status = "hidden";
  profile.nickname = "";
  assert.equal((await api("profile", member, "PUT", profile)).status, 200);
  assert.equal((await api("profile", member)).value.profile.nickname, "");
  assert.equal((await getPin()).status, "hidden");
  assert.equal((await getPin()).nickname, undefined);
  assert(!(await api("map", member)).value.members.some(({ id }) => id === memberId));

  const update = JSON.stringify({ ...settings, overrideDays: 7 });
  const started = once(server, "request");
  const pending = httpRequest(base + "/api/admin", {
    method: "PUT", headers: {
      Origin: site, Cookie: admin, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(update),
    },
  });
  const finished = once(pending, "response");
  try {
    pending.write(update.slice(0, 1));
    await started;
    assert.equal((await api("logout", admin, "POST")).status, 200);
    pending.end(update.slice(1));
    const [response] = await finished;
    response.resume();
    assert.equal(response.statusCode, 401);
    assert.deepEqual(store.settings(), settings);
  } finally {
    pending.destroy();
    await finished.catch(() => {});
  }
});
