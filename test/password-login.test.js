import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../server/app.js";
import { loadCities } from "../server/cities.js";
import { hashPassword, loginIdentifier, usernameIdentifier } from "../server/password.js";
import { openStore } from "../server/store.js";

test("Usernames count Han characters, including those outside the basic multilingual plane", () => {
  assert.equal(usernameIdentifier("小鹿"), "小鹿");
  assert.equal(usernameIdentifier("张𠮷_A1"), "张𠮷_a1");
  assert.equal(usernameIdentifier("𠮷".repeat(16)), "𠮷".repeat(16));
  assert.equal(usernameIdentifier("𠮷".repeat(17)), null);
  assert.equal(usernameIdentifier("\uF900鹿"), usernameIdentifier("豈鹿"));
  for (const invalid of ["鹿", "小 鹿", "小鹿！", "小鹿🦌"]) {
    assert.equal(usernameIdentifier(invalid), null);
  }
});

test("Members can register, sign out, and sign back in with a username while legacy sign-in is paused", async (t) => {
  const origin = "https://map.example.test";
  const store = openStore(":memory:");
  const unexpected = () => assert.fail("a paused provider was called");
  const server = createApp({
    store, cities: loadCities(), providers: { qq: { start: unexpected }, mua: { start: unexpected } },
    delivery: { email: unexpected, phone: unexpected },
    geo: { city: async () => null, country: async () => null },
    origin, timeZone: "Asia/Shanghai", admins: new Set(),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });

  const base = "http://127.0.0.1:" + server.address().port;
  const get = (path, cookie) => fetch(base + path, {
    redirect: "manual", headers: cookie ? { Cookie: cookie } : {},
  });
  const session = async (cookie) => (await get("/api/session", cookie)).json();
  const post = (path, data, headers) => fetch(base + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { "Content-Type": "application/json", Origin: origin, "X-Forwarded-Proto": "https", ...headers },
  });
  const credentials = { username: "Map_Member", password: "initial-test-password" };
  const register = (data = credentials, headers) => post("/api/register/password", data, headers);
  const login = (data = credentials) => post("/api/login/password", data);
  const responseCookie = (response) => response.headers.get("set-cookie").split(";")[0];

  const unauthenticated = await session();
  assert.equal(unauthenticated.legacyLogin, false);
  assert.deepEqual(unauthenticated.providers, { qq: false, mua: false });
  assert.equal(unauthenticated.qqAvatar, true);
  assert.equal(unauthenticated.usernameLoginOrigin, origin);
  assert.equal((await register(credentials, { Origin: "https://another.example.test" })).status, 403);
  assert.equal((await register(credentials, { "X-Forwarded-Proto": "http" })).status, 403);
  assert.equal((await register({ ...credentials, username: "bad@name" })).status, 400);
  assert.equal((await register({ ...credentials, password: "short" })).status, 400);
  assert.equal((await login()).status, 401);

  const results = await Promise.all([register(), register({ ...credentials, username: "map_member" })]);
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const registration = results.find(response => response.status === 201);
  assert.match(registration.headers.get("set-cookie"), /^__Host-mianji_session=.*; HttpOnly;.*; Secure$/);
  const cookie = responseCookie(registration);
  const first = await session(cookie);
  assert.equal(first.viewer.status, "available");
  assert.equal(first.viewer.nickname, results[0].status === 201 ? credentials.username : "map_member");
  assert.equal(Object.hasOwn(first.viewer, "username"), false);
  const profile = await (await get("/api/profile", cookie)).json();
  assert.deepEqual(profile.bindings, { email: null, phone: null, qq: false, mua: false });
  assert.ok(!JSON.stringify(profile).includes(credentials.password));

  assert.equal((await post("/api/login/code/request", { channel: "email", identifier: "a@example.test" })).status, 404);
  assert.equal((await post("/api/bindings/qq/start", {}, { Cookie: cookie })).status, 404);
  for (const provider of ["qq", "mua"]) {
    assert.equal((await get("/auth/" + provider + "/start")).headers.get("location"), "/?login=unavailable");
  }

  assert.equal((await post("/api/logout", {}, { Cookie: cookie })).status, 200);
  assert.equal((await session(cookie)).viewer, null);
  assert.equal((await login({ ...credentials, password: "wrong-password" })).status, 401);
  const again = await login({ ...credentials, username: "MAP_MEMBER" });
  assert.equal(again.status, 200);
  assert.equal((await session(responseCookie(again))).viewer.id, first.viewer.id);

  const hash = store.passwordCredential("map_member").hash;
  assert.match(hash, /^[a-f0-9]{128}$/);
  store.createPasswordAccount(["old@example.test"], hash);
  assert.equal((await login({ identifier: "old@example.test", password: credentials.password })).status, 404);

  const newPassword = "reset-test-password";
  store.resetPassword("map_member", await hashPassword(newPassword));
  assert.equal((await session(responseCookie(again))).viewer, null);
  assert.equal((await login()).status, 401);
  assert.equal((await login({ ...credentials, password: newPassword })).status, 200);

  const chineseCredentials = { ...credentials, username: "小鹿" };
  const chineseRegistration = await register(chineseCredentials);
  assert.equal(chineseRegistration.status, 201);
  const chineseCookie = responseCookie(chineseRegistration);
  const chineseViewer = (await session(chineseCookie)).viewer;
  assert.equal(chineseViewer.nickname, "小鹿");
  assert.equal(chineseViewer.status, "available");
  assert.notEqual(chineseViewer.id, first.viewer.id);
  assert.equal((await register(chineseCredentials)).status, 409);
  assert.equal((await post("/api/logout", {}, { Cookie: chineseCookie })).status, 200);
  assert.equal((await session(chineseCookie)).viewer, null);
  const chineseLogin = await login(chineseCredentials);
  assert.equal(chineseLogin.status, 200);
  assert.equal((await session(responseCookie(chineseLogin))).viewer.id, chineseViewer.id);
});

test("Email and phone share an account, and a password reset invalidates existing sessions", async () => {
  const origin = "https://map.example.test";
  const store = openStore(":memory:");
  const server = createApp({
    store, cities: loadCities(), providers: {}, geo: { city: async () => null, country: async () => null },
    origin, timeZone: "Asia/Shanghai", admins: new Set(), legacyLogin: true,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const session = (cookie) => fetch(base + "/api/session", { headers: cookie ? { Cookie: cookie } : {} }).then(res => res.json());
  const login = (identifier, password, protocol = "https") => fetch(base + "/api/login/password", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, "X-Forwarded-Proto": protocol },
    body: JSON.stringify({ identifier, password }),
  });
  const email = "member@example.test";
  const phone = "13800138000";
  const password = "test-password-used-before-reset";

  try {
    assert.equal((await session()).passwordLoginOrigin, null);
    const hash = await hashPassword(password);
    const id = store.createPasswordAccount([email, loginIdentifier(phone)], hash);
    assert.throws(() => store.createPasswordAccount([email, "+12025550123"], hash), /已开通/);
    assert.equal(store.passwordCredential("+12025550123"), undefined);
    assert.equal((await session()).passwordLoginOrigin, origin);
    assert.equal((await login(email, password, "http")).status, 403);
    assert.equal((await login(email, "wrong-password")).status, 401);
    const byEmail = await login(email.toUpperCase(), password);
    const byPhone = await login(phone, password);
    assert.equal(byEmail.status, 200);
    assert.equal(byPhone.status, 200);
    const emailCookie = byEmail.headers.get("set-cookie");
    assert.match(emailCookie, /^__Host-mianji_session=.*; HttpOnly;.*; Secure$/);
    const first = await session(emailCookie.split(";")[0]);
    const second = await session(byPhone.headers.get("set-cookie").split(";")[0]);
    assert.equal(first.viewer.id, id);
    assert.deepEqual(first.viewer, second.viewer);
    assert.ok(!JSON.stringify(first).includes(email));
    assert.ok(!JSON.stringify(first).includes(phone));

    const nextPassword = "test-password-used-after-reset";
    store.resetPassword(loginIdentifier(phone), await hashPassword(nextPassword));
    assert.equal((await session(emailCookie.split(";")[0])).viewer, null);
    assert.equal((await login(email, password)).status, 401);
    assert.equal((await login(email, nextPassword)).status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    store.close();
  }
});
