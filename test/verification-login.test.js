import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../server/app.js";
import { createAuthDelivery } from "../server/auth-delivery.js";
import { loadCities } from "../server/cities.js";
import { createProviders } from "../server/oauth.js";
import { previewProviders } from "../server/demo.js";
import { schoolForMuaEmail } from "../server/mua-schools.js";
import { openStore } from "../server/store.js";

async function loginServer(t, options) {
  const store = openStore(":memory:");
  const server = createApp({
    store, cities: loadCities(), providers: {}, admins: new Set(), timeZone: "Asia/Shanghai",
    geo: { city: async () => null, country: async () => null }, ...options,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const get = (path, cookie, headers = {}) => fetch(base + path, {
    redirect: "manual", headers: cookie ? { Cookie: cookie, ...headers } : headers,
  });
  const session = async (cookie) => (await get("/api/session", cookie)).json();
  const write = (method, path, body, headers) => fetch(base + "/api/" + path, {
    method, body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Origin: options.origin, "X-Forwarded-Proto": "https", ...headers },
  });
  return {
    store, get, session,
    post: (path, body, headers) => write("POST", path, body, headers),
    put: (path, body, headers) => write("PUT", path, body, headers),
    remove: (path, headers) => write("DELETE", path, {}, headers),
  };
}

const cookie = (response) => response.headers.get("set-cookie").split(";")[0];

test("MUA reads the registered email only when the caller requests it", async () => {
  const { mua } = createProviders({ MUA_CLIENT_ID: "test", MUA_CLIENT_SECRET: "test" }, async (url) =>
    Response.json(url.endsWith("/token")
      ? { access_token: "test-access-token" }
      : { sub: "TEST:1", nickname: "MUA 测试资料", email: "local@example.test" }));
  const redirect = "https://map.example.test/auth/mua/callback";
  assert.equal((await mua.complete(redirect, "code")).email, undefined);
  assert.equal((await mua.complete(redirect, "code", null, { includeEmail: true })).email, "local@example.test");
});

test("MUA school matching accepts known campus domains and exact institution-code domains", () => {
  const schools = {
    "sjtu.edu.cn": "上海交通大学",
    "mail.nwpu.edu.cn": "西北工业大学",
    "csu.edu.cn": "中南大学",
    "stu.xidian.edu.cn": "西安电子科技大学",
    "nuaa.edu.cn": "南京航空航天大学",
    "stu2021.jnu.edu.cn": "暨南大学",
    "cauc.edu.cn": "中国民航大学",
    "stu.cpu.edu.cn": "中国药科大学",
    "cumt.edu.cn": "中国矿业大学",
    "student.hcmus.edu.vn": "胡志明市国家大学自然科学大学",
    "12606.mua": "重庆工贸职业技术学院",
    "10337.mua": "浙江工业大学",
    "13571.mua": "无锡太湖学院",
    "11819.mua": "东莞理工学院",
    "12958.mua": "清远职业技术学院",
    "10319.mua": "南京师范大学",
    "10001.mua": "北京大学",
  };
  for (const [domain, name] of Object.entries(schools)) {
    assert.deepEqual(schoolForMuaEmail(" Preview@" + domain.toUpperCase() + " "), { school: name, domain });
  }
  for (const domain of ["qq.com", "bad-sjtu.edu.cn", "sjtu.edu.cn.example.test", "x.10337.mua",
    "10337.mua.example.test", "010337.mua", "00000.mua", "example.edu.cn"]) {
    assert.equal(schoolForMuaEmail("10337@" + domain), null);
  }
  assert.equal(schoolForMuaEmail(null), null);
});

test("MUA sign-in and binding suggest a school without writing it before confirmation", async (t) => {
  const origin = "http://127.0.0.1:4181";
  const { get, post, put, session } = await loginServer(t, { origin, legacyLogin: true, providers: previewProviders(origin) });
  async function authorize(code, member) {
    const start = member ? await post("bindings/mua/start", {}, { Cookie: member }) : await get("/auth/mua/start");
    const url = new URL(member ? (await start.json()).url : start.headers.get("location"));
    const cookies = cookie(start) + (member ? "; " + member : "");
    return get("/auth/mua/callback?state=" + url.searchParams.get("state") + "&code=" + code, cookies);
  }
  const profile = async (member) => (await (await get("/api/profile", member)).json()).profile;
  const answer = (member, accepted, current) => post("profile/school-suggestion", { accepted, current }, { Cookie: member });

  const first = cookie(await authorize("a"));
  assert.deepEqual((await session(first)).muaSchoolSuggestion, { school: "上海交通大学", domain: "sjtu.edu.cn", current: "" });
  assert.equal((await profile(first)).school, "");
  assert.equal((await answer(first, false, "")).status, 200);
  assert.equal((await session(first)).muaSchoolSuggestion, null);
  assert.equal((await profile(first)).school, "");

  const second = cookie(await authorize("a"));
  assert.equal((await answer(second, true, "")).status, 200);
  assert.equal((await profile(second)).school, "上海交通大学");
  assert.equal((await session(cookie(await authorize("a")))).muaSchoolSuggestion, null);
  const overseas = cookie(await authorize("c"));
  assert.deepEqual((await session(overseas)).muaSchoolSuggestion, {
    school: "胡志明市国家大学自然科学大学", domain: "student.hcmus.edu.vn", current: "",
  });

  const member = cookie(await post("register/password", { username: "本地成员", password: "Test-Password-927" }));
  const previous = { school: "原学校", nickname: "保留的昵称", bio: "保留的资料", status: "hidden", rules: [] };
  assert.equal((await put("profile", previous, { Cookie: member })).status, 200);
  assert.equal((await authorize("b", member)).headers.get("location"), "/?binding=ok#profile");
  assert.deepEqual((await session(member)).muaSchoolSuggestion, { school: "浙江工业大学", domain: "10337.mua", current: "原学校" });
  assert.equal((await profile(member)).school, "原学校");
  assert.equal((await put("profile", { ...previous, school: "另一窗口修改的学校" }, { Cookie: member })).status, 200);
  assert.equal((await answer(member, true, "原学校")).status, 409);
  assert.equal((await profile(member)).school, "另一窗口修改的学校");
  assert.equal((await answer(member, true, "另一窗口修改的学校")).status, 200);
  const saved = await profile(member);
  assert.equal(saved.school, "浙江工业大学");
  assert.equal(saved.nickname, previous.nickname);
  assert.equal(saved.bio, previous.bio);
  assert.equal((await session(member)).muaSchoolSuggestion, null);
});

const sesConfig = {
  EMAIL_PROVIDER: "tencent-ses",
  EMAIL_FROM: "Meep <login@example.test>",
  TENCENT_SES_SECRET_ID: "fixture-id",
  TENCENT_SES_SECRET_KEY: "fixture-key",
  TENCENT_SES_REGION: "ap-guangzhou",
  TENCENT_SES_TEMPLATE_ID: "100091",
};

test("Tencent SES uses a signed SendEmail request and treats API errors as delivery failures", async () => {
  const sent = [];
  let rejected = false;
  const delivery = createAuthDelivery(sesConfig, async (url, options) => {
    sent.push({ url, ...options });
    return Response.json({ Response: rejected
      ? { Error: { Code: "OperationDenied.TemplateStatusError" }, RequestId: "error" }
      : { MessageId: "accepted", RequestId: "success" } });
  }, () => Date.UTC(2026, 11, 2, 2));

  await delivery.email("member@example.test", "012345");
  const request = sent[0];
  assert.equal(request.url, "https://ses.tencentcloudapi.com/");
  assert.equal(request.method, "POST");
  assert.equal(request.headers["X-TC-Action"], "SendEmail");
  assert.equal(request.headers["X-TC-Version"], "2020-10-02");
  assert.equal(request.headers["X-TC-Region"], "ap-guangzhou");
  assert.equal(request.headers["X-TC-Timestamp"], "1796176800");
  assert.equal(request.headers.Authorization, "TC3-HMAC-SHA256 Credential=fixture-id/2026-12-02/ses/tc3_request,"
    + " SignedHeaders=content-type;host;x-tc-action, Signature=0be709f8f9ca3fd3962efe91f9a5a6e2f914d0869524d61277b5ae470504d9fc");
  assert.deepEqual(JSON.parse(request.body), {
    FromEmailAddress: "Meep <login@example.test>",
    Destination: ["member@example.test"],
    Subject: "面基地图登录验证码",
    Template: { TemplateID: 100091, TemplateData: '{"code":"012345"}' },
    TriggerType: 1,
    Unsubscribe: "0",
  });

  rejected = true;
  await assert.rejects(delivery.email("member@example.test", "987654"), /Tencent SES did not accept/);
  assert.equal(createAuthDelivery({ ...sesConfig, TENCENT_SES_TEMPLATE_ID: "0", RESEND_API_KEY: "other-provider" }).email, undefined);
});

test("Loopback port 4207 verifies the code sent through Tencent SES without returning it in the page", async (t) => {
  const origin = "http://127.0.0.1:4207";
  const sent = [];
  const delivery = createAuthDelivery(sesConfig, async (url, options) => {
    sent.push({ url, payload: JSON.parse(options.body) });
    return Response.json({ Response: { MessageId: "accepted" } });
  });
  const { session, post } = await loginServer(t, { origin, delivery, liveTest: true });
  assert.deepEqual((await session()).codeLogin, { email: true, phone: false, preview: false, liveTest: true, origin });
  const email = { channel: "email", identifier: "member@example.test" };
  const requested = await post("login/code/request", email);
  assert.equal(requested.status, 200);
  const { challenge, previewCode } = await requested.json();
  assert.equal(previewCode, undefined);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].payload.Destination, [email.identifier]);
  const { code } = JSON.parse(sent[0].payload.Template.TemplateData);
  const signIn = await post("login/code/verify", { ...email, challenge, code });
  assert.equal(signIn.status, 200);
  assert.match(cookie(signIn), /^mianji_session_live_test_4207=/);
  assert.ok((await session(cookie(signIn))).viewer);
});

test("Opt-in loopback email delivery binds and logs in to an existing username account", async (t) => {
  const origin = "http://127.0.0.1:4206";
  const sent = [];
  let now = Date.now();
  const delivery = createAuthDelivery(sesConfig, async (url, options) => {
    assert.equal(url, "https://ses.tencentcloudapi.com/");
    sent.push(JSON.parse(options.body));
    return Response.json({ Response: { MessageId: "accepted" } });
  }, () => now);
  delivery.phone = async () => assert.fail("The loopback email switch enabled SMS.");
  const { session, post } = await loginServer(t, {
    origin, legacyLogin: true, localEmailVerification: true, delivery, clock: () => now,
  });
  const available = await session();
  assert.equal(available.usernameLoginOrigin, origin);
  assert.deepEqual(available.codeLogin, { email: true, phone: false, preview: false, liveTest: false, origin });
  const registered = await post("register/password", { username: "邮箱测试", password: "Test-password-902" });
  assert.equal(registered.status, 201);
  const member = cookie(registered);
  assert.match(member, /^mianji_session=/);
  const user = (await session(member)).viewer;
  const headers = { Cookie: member };
  const email = { channel: "email", identifier: "existing-member@example.test" };
  const first = await post("bindings/code/request", email, headers);
  assert.equal(first.status, 200);
  const binding = await first.json();
  assert.equal(binding.previewCode, undefined);
  const { code: bindingCode } = JSON.parse(sent[0].Template.TemplateData);
  const proof = { ...email, challenge: binding.challenge, code: bindingCode };
  assert.equal((await post("login/code/verify", proof)).status, 401);
  const bound = await post("bindings/code/verify", proof, headers);
  assert.equal((await bound.json()).bindings.email, "e•••@example.test");
  assert.equal((await post("logout", {}, headers)).status, 200);

  now += 60_000;
  const next = await post("login/code/request", email);
  assert.equal(next.status, 200);
  const { challenge } = await next.json();
  const { code } = JSON.parse(sent[1].Template.TemplateData);
  const returned = await post("login/code/verify", { ...email, challenge, code });
  assert.equal(returned.status, 200);
  assert.equal((await session(cookie(returned))).viewer.id, user.id);

  const otherHost = await loginServer(t, {
    origin: "http://map.example.test", legacyLogin: true, localEmailVerification: true, delivery,
  });
  assert.equal((await otherHost.session()).codeLogin.email, false);
});

test("Loopback delivery testing uses the configured sender without exposing the code", async (t) => {
  const sent = [];
  const origin = "http://127.0.0.1:4180";
  const delivery = { email: async (identifier, code) => sent.push({ identifier, code }) };
  const { session, post } = await loginServer(t, { origin, delivery, liveTest: true });
  assert.deepEqual((await session()).codeLogin, { email: true, phone: false, preview: false, liveTest: true, origin });
  const email = { channel: "email", identifier: "meep@example.test" };
  assert.equal((await post("login/code/request", email, { Origin: "http://localhost:4180" })).status, 403);
  assert.equal((await post("login/code/request", { channel: "phone", identifier: "13800138000" })).status, 503);
  const requested = await post("login/code/request", email);
  assert.equal(requested.status, 200);
  const { challenge, previewCode } = await requested.json();
  assert.equal(previewCode, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].identifier, email.identifier);
  const signedIn = await post("login/code/verify", { ...email, challenge, code: sent[0].code });
  assert.equal(signedIn.status, 200);
  assert.match(cookie(signedIn), /^mianji_session_live_test_4180=/);

  const ordinary = await loginServer(t, { origin, delivery, legacyLogin: true });
  assert.equal((await ordinary.post("login/code/request", email)).status, 503);
  assert.equal(sent.length, 1);
});

test("Local auth preview offers self-registration alongside all four simulated login methods", async (t) => {
  const origin = "http://127.0.0.1:4224";
  const { post, session } = await loginServer(t, { origin, preview: true, providers: previewProviders(origin) });
  const guest = await session();
  assert.equal(guest.usernameLoginOrigin, origin);
  assert.deepEqual(guest.providers, { qq: true, mua: true });
  assert.equal(guest.codeLogin.preview, true);
  assert.equal(guest.codeLogin.email, true);
  assert.equal(guest.codeLogin.phone, true);

  const credentials = { username: "预览成员", password: "preview-example-password" };
  const registration = await post("register/password", credentials);
  assert.equal(registration.status, 201);
  assert.deepEqual(await registration.json(), { ok: true, newMember: true });
  const registeredCookie = cookie(registration);
  assert.match(registeredCookie, /^mianji_session_preview_4224=/);
  const { viewer } = await session(registeredCookie);
  assert.equal(viewer.nickname, credentials.username);

  assert.equal((await post("logout", {}, { Cookie: registeredCookie })).status, 200);
  assert.equal((await session(registeredCookie)).viewer, null);
  const login = await post("login/password", credentials);
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { ok: true });
  assert.equal((await session(cookie(login))).viewer.id, viewer.id);
});

test("Separate email and phone verification register accounts and sign back into each original account", async (t) => {
  let now = Date.now();
  const { session, post } = await loginServer(t, {
    origin: "http://127.0.0.1:4180", preview: true, clock: () => now,
  });
  assert.equal((await session()).viewer, null);
  assert.equal((await post("login/code/request", { channel: "email", identifier: "13800138000" })).status, 400);
  const ids = [];
  for (const [channel, identifier, normalized] of [
    ["email", "Test@example.test", "test@example.test"],
    ["phone", "13800138000", "+8613800138000"],
  ]) {
    const first = { channel, identifier };
    const requested = await post("login/code/request", first);
    assert.equal(requested.status, 200);
    const { challenge, previewCode: code } = await requested.json();
    assert.match(code, /^\d{6}$/);
    assert.equal((await post("login/code/request", first)).status, 429);
    assert.equal((await session()).viewer, null);
    const verification = { channel, identifier: normalized, challenge, code };
    assert.equal((await post("login/code/verify", { ...verification, challenge: "wrong" })).status, 401);
    const wrongCode = code === "000000" ? "000001" : "000000";
    assert.equal((await post("login/code/verify", { ...verification, code: wrongCode })).status, 401);
    const login = await post("login/code/verify", verification);
    assert.equal(login.status, 200);
    assert.deepEqual(await login.json(), { ok: true, newMember: true });
    const memberCookie = cookie(login);
    assert.match(memberCookie, /^mianji_session_preview_4180=/);
    const { viewer } = await session(memberCookie);
    assert.equal(viewer.nickname, "");
    ids.push(viewer.id);
    assert.equal((await post("login/code/verify", verification)).status, 401);
    assert.equal((await post("logout", {}, { Cookie: memberCookie })).status, 200);
    assert.equal((await session(memberCookie)).viewer, null);

    now += 5000;
    const next = await post("login/code/request", first);
    assert.equal(next.status, 200);
    const nextCode = await next.json();
    const again = await post("login/code/verify", {
      ...first, challenge: nextCode.challenge, code: nextCode.previewCode,
    });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), { ok: true, newMember: false });
    assert.equal((await session(cookie(again))).viewer.id, viewer.id);
  }
  assert.notEqual(ids[0], ids[1]);
});

test("Public verification sends through configured services and preserves a member's password account", async (t) => {
  const sent = [];
  let now = Date.UTC(2026, 10, 21);
  const delivery = createAuthDelivery({
    RESEND_API_KEY: "test-token", EMAIL_FROM: "no-reply@example.test",
    TENCENT_SMS_SECRET_ID: "test-id", TENCENT_SMS_SECRET_KEY: "test-key",
    TENCENT_SMS_APP_ID: "12345", TENCENT_SMS_SIGN_NAME: "test-sign", TENCENT_SMS_TEMPLATE_ID: "67890",
  }, async (url, options) => {
    sent.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    return Response.json(url.includes("resend.com") ? { id: "email-test" }
      : { Response: { SendStatusSet: [{ Code: "Ok" }] } });
  }, () => now);
  const { store, session, post } = await loginServer(t, {
    origin: "https://map.example.test", delivery, preview: true, clock: () => now,
  });
  assert.equal((await session()).codeLogin.preview, false);
  const email = "member@example.test";
  const phone = "+8613800138000";
  const id = store.createPasswordAccount([email, phone], "unused-password-hash");
  const emailLogin = { channel: "email", identifier: email };
  assert.equal((await post("login/code/request", emailLogin, { "X-Forwarded-Proto": "http" })).status, 403);
  assert.equal((await post("login/code/request", emailLogin, { Origin: "https://another.example.test" })).status, 403);
  assert.equal(sent.length, 0);

  const emailRequest = await post("login/code/request", emailLogin);
  assert.equal(emailRequest.status, 200);
  const emailResult = await emailRequest.json();
  assert.equal(emailResult.previewCode, undefined);
  assert.equal(sent[0].url, "https://api.resend.com/emails");
  assert.deepEqual(sent[0].body.to, [email]);
  const emailCode = /\d{6}/.exec(sent[0].body.text)[0];
  const signedIn = await post("login/code/verify", { ...emailLogin, challenge: emailResult.challenge, code: emailCode });
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.headers.get("set-cookie"), /^__Host-mianji_session=.*; Secure$/);
  assert.equal((await session(cookie(signedIn))).viewer.id, id);

  const phoneLogin = { channel: "phone", identifier: phone };
  const smsRequest = await post("login/code/request", phoneLogin);
  assert.equal(smsRequest.status, 200);
  const smsResult = await smsRequest.json();
  assert.equal(smsResult.previewCode, undefined);
  assert.equal(sent[1].url, "https://sms.tencentcloudapi.com/");
  assert.equal(sent[1].headers["X-TC-Action"], "SendSms");
  assert.match(sent[1].headers.Authorization, /Credential=test-id\/2026-11-21\/sms\/tc3_request.*Signature=[a-f0-9]{64}$/);
  assert.deepEqual(sent[1].body.PhoneNumberSet, [phone]);
  const [smsCode] = sent[1].body.TemplateParamSet;
  const smsLogin = await post("login/code/verify", { ...phoneLogin, challenge: smsResult.challenge, code: smsCode });
  assert.equal(smsLogin.status, 200);
  assert.equal((await session(cookie(smsLogin))).viewer.id, id);

  now += 60_000;
  const reissue = await post("login/code/request", phoneLogin);
  assert.equal(reissue.status, 200);
  const { challenge } = await reissue.json();
  now += 5 * 60_000;
  assert.equal((await post("login/code/verify", {
    ...phoneLogin, challenge, code: sent[2].body.TemplateParamSet[0],
  })).status, 401);
});

test("The four bound login methods resolve to one profile, with session-bound proofs and ownership conflicts", async (t) => {
  const origin = "http://127.0.0.1:4181";
  let now = Date.now();
  const { get, post, put, session } = await loginServer(t, {
    origin, preview: true, providers: previewProviders(origin), clock: () => now,
  });

  async function codeProof(path, input, member) {
    const response = await post(path + "/request", input, { Cookie: member ?? "" });
    assert.equal(response.status, 200);
    const { challenge, previewCode: code } = await response.json();
    return { ...input, challenge, code };
  }

  async function signInContact(input) {
    now += 3000;
    const proof = await codeProof("login/code", input);
    const response = await post("login/code/verify", proof);
    assert.equal(response.status, 200);
    return cookie(response);
  }

  async function oauthStart(provider, member) {
    const response = member
      ? await post("bindings/" + provider + "/start", {}, { Cookie: member })
      : await get("/auth/" + provider + "/start");
    assert.equal(response.status, member ? 200 : 303);
    const target = new URL(member ? (await response.json()).url : response.headers.get("location"));
    return { browser: cookie(response), state: target.searchParams.get("state") };
  }

  const oauthFinish = (provider, { browser, state }, member = "", subject = "a") =>
    get("/auth/" + provider + "/callback?state=" + state + "&code=" + subject, browser + (member ? "; " + member : ""));
  const profile = async (member) => (await get("/api/profile", member)).json();
  const email = { channel: "email", identifier: "owner@example.test" };
  const phone = { channel: "phone", identifier: "13800138000" };
  const otherEmail = { channel: "email", identifier: "other@example.test" };
  const owner = await signInContact(email);
  const other = await signInContact(otherEmail);
  const originalId = (await session(owner)).viewer.id;
  const key = (await profile(owner)).accountKey;
  const save = await put("profile", { nickname: "保留的昵称", status: "hidden", rules: [] }, { Cookie: owner });
  assert.equal(save.status, 200);
  assert.equal((await post("bindings/code/request", phone)).status, 401);
  assert.equal((await post("bindings/qq/start", {}, { Cookie: owner, Origin: "https://other.example.test" })).status, 403);

  const phoneProof = await codeProof("bindings/code", phone, owner);
  assert.equal((await post("bindings/code/verify", phoneProof, { Cookie: other })).status, 401);
  assert.equal((await post("login/code/verify", phoneProof)).status, 401);
  assert.equal((await post("bindings/code/verify", phoneProof, { Cookie: owner })).status, 200);
  assert.equal((await post("bindings/code/verify", phoneProof, { Cookie: owner })).status, 401);

  const wrongSession = await oauthStart("qq", owner);
  assert.equal((await oauthFinish("qq", wrongSession, other)).headers.get("location"), "/?binding=expired#profile");
  for (const provider of ["qq", "mua"]) {
    const proof = await oauthStart(provider, owner);
    const bound = await oauthFinish(provider, proof, owner);
    assert.equal(bound.headers.get("location"), "/?binding=ok#profile");
    assert.deepEqual(bound.headers.getSetCookie(), []);
    const usedByOther = await oauthStart(provider, other);
    assert.equal((await oauthFinish(provider, usedByOther, other)).headers.get("location"), "/?binding=conflict#profile");
  }

  now += 3000;
  const duplicate = await codeProof("bindings/code", phone, other);
  assert.equal((await post("bindings/code/verify", duplicate, { Cookie: other })).status, 409);
  assert.equal((await post("logout", {}, { Cookie: owner })).status, 200);
  assert.equal((await session(owner)).viewer, null);

  const logins = [await signInContact(email), await signInContact(phone)];
  for (const provider of ["qq", "mua"]) {
    const signedIn = await oauthFinish(provider, await oauthStart(provider));
    assert.equal(signedIn.headers.get("location"), "/");
    logins.push(cookie(signedIn));
  }
  for (const login of logins) {
    assert.equal((await session(login)).viewer.id, originalId);
    const data = await profile(login);
    assert.equal(data.accountKey, key);
    assert.equal(data.profile.nickname, "保留的昵称");
    assert.deepEqual(data.bindings, { email: "o•••@example.test", phone: "••••8000", qq: true, mua: true });
  }
  const map = await (await get("/api/map", other)).json();
  assert.deepEqual(map.members, []);

});

test("An independent OAuth account can be merged after proof, while either profile can be kept", async (t) => {
  for (const [provider, choice] of [["mua", "current"], ["mua", "source"], ["qq", "current"]]) {
    await t.test(provider + " " + choice, async (t) => {
      const origin = "http://127.0.0.1:4181";
      let now = Date.now();
      const { get, post, put, remove, session, store } = await loginServer(t, {
        origin, legacyLogin: true, providers: previewProviders(origin), clock: () => now,
      });
      const username = { username: "样例用户", password: "local-test-Password6" };
      const mainLogin = await post("register/password", username);
      assert.equal(mainLogin.status, 201);
      const mainCookie = cookie(mainLogin);
      const mainId = (await session(mainCookie)).viewer.id;
      const headers = { Cookie: mainCookie };
      assert.equal((await session()).passwordLoginOrigin, null);
      assert.deepEqual((await session()).passwordLogin, { email: false, phone: false });
      assert.equal((await post("login/password", { identifier: "user@example.test", password: username.password })).status, 404);
      store.createPasswordAccount(["legacy@example.test"], "unused-password-hash");
      assert.deepEqual((await session()).passwordLogin, { email: true, phone: false });
      assert.equal((await post("login/password", { identifier: "13800138000", password: username.password })).status, 404);

      async function authorize(member) {
        const start = member ? await post("bindings/" + provider + "/start", {}, { Cookie: member }) : await get("/auth/" + provider + "/start");
        const url = new URL(member ? (await start.json()).url : start.headers.get("location"));
        const cookies = cookie(start) + (member ? "; " + member : "");
        return get("/auth/" + provider + "/callback?code=a&state=" + url.searchParams.get("state"), cookies);
      }

      const otherCookie = cookie(await authorize());
      const otherId = (await session(otherCookie)).viewer.id;
      assert.notEqual(otherId, mainId);
      const trip = (city) => ({ kind: "trip", city, annual: false, start: "2026-12-02", end: "2026-12-04" });
      const save = (member, nickname, rules) => put("profile", { nickname, status: "hidden", rules }, { Cookie: member });
      assert.equal((await save(mainCookie, "主账号资料", [trip(1796236)])).status, 200);
      assert.equal((await save(otherCookie, "外部账号资料", [trip(1816670), trip(1796236)])).status, 200);
      const memberSession = (member) => store.getSession(member.split("=")[1], now);
      const mainSession = memberSession(mainCookie);
      const otherSession = memberSession(otherCookie);
      store.saveProfile(mainId, mainSession.account.profile, "2026-12-02", Buffer.from("main avatar"));
      store.saveProfile(otherId, otherSession.account.profile, "2026-12-02", Buffer.from("external avatar"));
      assert.equal(store.claimReleaseAnnouncement(otherSession.session.token_hash, "v1.3.0", now), true);
      const previewPath = "/api/bindings/merge";
      assert.equal((await get(previewPath, mainCookie)).status, 409);
      assert.equal((await authorize(mainCookie)).headers.get("location"), "/?binding=merge#profile");
      assert.equal((await get(previewPath, otherCookie)).status, 409);
      assert.equal((await remove("bindings/merge", headers)).status, 200);
      assert.equal((await get(previewPath, mainCookie)).status, 409);
      assert.equal((await session(otherCookie)).viewer.id, otherId);
      assert.equal((await authorize(mainCookie)).headers.get("location"), "/?binding=merge#profile");
      const preview = await (await get(previewPath, mainCookie)).json();
      assert.equal(preview.source.details.find(({ key }) => key === "nickname").value, "外部账号资料");
      assert.equal(preview.current.details.find(({ key }) => key === "nickname").value, "主账号资料");
      const confirm = (revision) => post("bindings/merge", { choice, revision }, headers);
      assert.equal((await post("bindings/merge", { choice, revision: preview.revision }, { Cookie: otherCookie })).status, 409);
      assert.equal((await post("bindings/merge", { choice, revision: preview.revision }, { ...headers, Origin: "https://another.example.test" })).status, 403);
      assert.equal((await save(otherCookie, "更新后的外部账号资料", [trip(1816670), trip(1796236)])).status, 200);
      assert.equal((await confirm(preview.revision)).status, 409);

      const latest = await (await get(previewPath, mainCookie)).json();
      now += 10 * 60_000;
      assert.equal((await confirm(latest.revision)).status, 409);
      assert.equal((await authorize(mainCookie)).headers.get("location"), "/?binding=merge#profile");
      const ready = await (await get(previewPath, mainCookie)).json();
      assert.equal((await confirm(ready.revision)).status, 200);
      assert.equal((await confirm(ready.revision)).status, 409);
      assert.equal((await session(otherCookie)).viewer, null);
      assert.equal((await session(mainCookie)).viewer.id, mainId);
      assert.equal((await session(mainCookie)).viewer.nickname, choice === "current" ? "主账号资料" : "更新后的外部账号资料");
      const mergedProfile = await (await get("/api/profile", mainCookie)).json();
      assert.equal(mergedProfile.bindings[provider], true);
      assert.ok(mergedProfile.avatar.startsWith("/api/avatars/" + mainId + "/"));
      const avatar = await get(mergedProfile.avatar, mainCookie);
      assert.equal(avatar.status, 200);
      assert.equal(await avatar.text(), choice === "current" ? "main avatar" : "external avatar");
      assert.equal(store.claimReleaseAnnouncement(mainSession.session.token_hash, "v1.3.0", now), false);
      const data = await (await get("/api/trips", mainCookie)).json();
      assert.deepEqual(data.trips.map(({ city }) => city.id).sort(), [1796236, 1816670]);
      assert.equal((await session(cookie(await authorize()))).viewer.id, mainId);
      const passwordLogin = await post("login/password", username);
      assert.equal(passwordLogin.status, 200);
      assert.equal((await session(cookie(passwordLogin))).viewer.id, mainId);
    });
  }
});

test("Email and phone each need verified control and confirmation before merging an independent profile", async (t) => {
  for (const [channel, identifier, choice] of [
    ["email", "owner@example.test", "source"], ["phone", "13800138000", "current"],
  ]) {
    await t.test(channel, async (t) => {
      const origin = "https://map.example.test";
      let now = Date.now();
      let code;
      const deliver = async (_, value) => { code = value; };
      const { get, post, put, remove, session } = await loginServer(t, {
        origin, legacyLogin: true, delivery: { [channel]: deliver }, clock: () => now,
      });
      const credentials = { username: "主账户", password: "local-test-Password6" };
      const main = cookie(await post("register/password", credentials));
      const mainId = (await session(main)).viewer.id;
      const headers = { Cookie: main };
      const input = { channel, identifier };
      async function proof(path, headers) {
        now += 60_000;
        const response = await post(path + "/request", input, headers);
        assert.equal(response.status, 200);
        const { challenge } = await response.json();
        return { ...input, challenge, code };
      }
      const loginContact = async () => {
        const response = await post("login/code/verify", await proof("login/code"));
        assert.equal(response.status, 200);
        return cookie(response);
      };

      const source = await loginContact();
      const sourceId = (await session(source)).viewer.id;
      assert.notEqual(sourceId, mainId);
      const trip = (city) => ({ kind: "trip", city, annual: false, start: "2026-12-02", end: "2026-12-04" });
      const save = (member, nickname, city) => put("profile", {
        nickname, status: "available", rules: [trip(city)],
      }, { Cookie: member });
      assert.equal((await save(main, "当前资料", 1796236)).status, 200);
      assert.equal((await save(source, "独立资料", 1816670)).status, 200);

      const previewMerge = (member) => get("/api/bindings/merge", member, { "X-Forwarded-Proto": "https" });
      const binding = await proof("bindings/code", headers);
      const wrongCode = (binding.code[0] === "0" ? "1" : "0") + binding.code.slice(1);
      assert.equal((await post("bindings/code/verify", { ...binding, code: wrongCode }, headers)).status, 401);
      assert.equal((await post("bindings/code/verify", binding, { Cookie: source })).status, 401);
      assert.equal((await previewMerge(main)).status, 409);
      const offered = await post("bindings/code/verify", binding, headers);
      assert.equal(offered.status, 200);
      assert.deepEqual(await offered.json(), { merge: true });
      assert.equal((await previewMerge(source)).status, 409);
      assert.equal((await session(source)).viewer.id, sourceId);
      assert.equal((await remove("bindings/merge", headers)).status, 200);
      assert.equal((await previewMerge(main)).status, 409);
      assert.equal((await post("bindings/code/verify", binding, headers)).status, 401);
      assert.equal((await session(source)).viewer.id, sourceId);

      const restarted = await post("bindings/code/verify", await proof("bindings/code", headers), headers);
      assert.deepEqual(await restarted.json(), { merge: true });
      const preview = await (await previewMerge(main)).json();
      assert.equal(preview.provider, channel);
      assert.equal(preview.current.details.find(({ key }) => key === "nickname").value, "当前资料");
      assert.equal(preview.source.details.find(({ key }) => key === "nickname").value, "独立资料");
      const change = { choice, revision: preview.revision };
      assert.equal((await post("bindings/merge", change, { Cookie: source })).status, 409);
      assert.equal((await post("bindings/merge", change, headers)).status, 200);
      assert.equal((await post("bindings/merge", change, headers)).status, 409);
      assert.equal((await session(source)).viewer, null);

      const passwordLogin = await post("login/password", credentials);
      assert.equal(passwordLogin.status, 200);
      for (const member of [main, cookie(passwordLogin), await loginContact()]) {
        const { viewer } = await session(member);
        assert.equal(viewer.id, mainId);
        assert.equal(viewer.nickname, choice === "source" ? "独立资料" : "当前资料");
        const { bindings } = await (await get("/api/profile", member)).json();
        assert.ok(bindings[channel]);
      }
      const { trips } = await (await get("/api/trips", main)).json();
      assert.deepEqual(trips.map(({ city }) => city.id).sort(), [1796236, 1816670]);
    });
  }
});

test("MUA email is optional and a verified email needs separate confirmation before merging", async (t) => {
  const origin = "http://127.0.0.1:4181";
  let now = Date.now();
  const { get, post, session } = await loginServer(t, {
    origin, preview: true, providers: previewProviders(origin), clock: () => now,
  });
  const claimPath = "bindings/mua/email/claim";
  const profile = async (member) => (await get("/api/profile", member)).json();

  async function verify(path, input, member) {
    now += 4000;
    const headers = member ? { Cookie: member } : {};
    const request = await post(path + "/request", input, headers);
    assert.equal(request.status, 200);
    const { challenge, previewCode: code } = await request.json();
    return post(path + "/verify", { ...input, challenge, code }, headers);
  }

  async function authorize(code, member) {
    const start = member ? await post("bindings/mua/start", {}, { Cookie: member }) : await get("/auth/mua/start");
    assert.equal(start.status, member ? 200 : 303);
    const url = new URL(member ? (await start.json()).url : start.headers.get("location"));
    const cookies = cookie(start) + (member ? "; " + member : "");
    return get("/auth/mua/callback?state=" + url.searchParams.get("state") + "&code=" + code, cookies);
  }

  const current = cookie(await verify("login/code", { channel: "phone", identifier: "13800138000" }));
  const currentId = (await session(current)).viewer.id;
  const otherEmail = { channel: "email", identifier: "preview@student.hcmus.edu.vn" };
  const other = cookie(await verify("login/code", otherEmail));
  const otherId = (await session(other)).viewer.id;
  const claim = async (member) => (await post(claimPath, {}, { Cookie: member })).json();
  const bound = await authorize("a", current);
  assert.equal(bound.headers.get("location"), "/?binding=email#profile");
  assert.equal((await profile(current)).bindings.email, null);
  assert.equal((await claim(other)).email, null);
  const { email } = await claim(current);
  assert.equal(email, "preview@sjtu.edu.cn");
  assert.equal((await claim(current)).email, null);
  assert.equal((await profile(current)).bindings.email, null);
  assert.equal((await verify("bindings/code", { channel: "email", identifier: email }, current)).status, 200);
  assert.equal((await session(cookie(await verify("login/code", { channel: "email", identifier: email })))).viewer.id, currentId);

  const target = cookie(await verify("login/code", { channel: "phone", identifier: "13900139000" }));
  const targetId = (await session(target)).viewer.id;
  const standalone = cookie(await authorize("c"));
  assert.notEqual((await session(standalone)).viewer.id, targetId);
  assert.equal((await authorize("c", target)).headers.get("location"), "/?binding=merge#profile");
  assert.equal((await profile(target)).bindings.mua, false);
  const preview = await (await get("/api/bindings/merge", target)).json();
  assert.equal((await post("bindings/merge", { choice: "current", revision: preview.revision }, { Cookie: target })).status, 200);
  assert.equal((await claim(target)).email, otherEmail.identifier);
  const offer = await verify("bindings/code", otherEmail, target);
  assert.equal(offer.status, 200);
  assert.deepEqual(await offer.json(), { merge: true });
  assert.equal((await profile(target)).bindings.email, null);
  assert.equal((await post("bindings/merge", {}, { Cookie: target })).status, 400);
  assert.equal((await get("/api/bindings/merge", target)).status, 200);
  assert.equal((await session(other)).viewer.id, otherId);
  assert.equal((await session(cookie(await authorize("c")))).viewer.id, targetId);
  assert.equal((await session(cookie(await verify("login/code", otherEmail)))).viewer.id, otherId);
});

test("Direct MUA sign-in offers a deliverable email once and leaves virtual MUA addresses alone", async (t) => {
  const origin = "http://127.0.0.1:4181";
  const providers = previewProviders(origin);
  const originalComplete = providers.mua.complete;
  providers.mua.complete = (uri, code, verifier, options) => {
    const identity = originalComplete(uri, code, verifier, options);
    return code === "b" ? { ...identity, email: "test@10337.mua" } : identity;
  };
  const { get, post, session } = await loginServer(t, { origin, preview: true, providers });
  const claimPath = "bindings/mua/email/claim";
  async function signIn(code) {
    const start = await get("/auth/mua/start");
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    return get("/auth/mua/callback?state=" + state + "&code=" + code, cookie(start));
  }

  const signInA = await signIn("a");
  assert.equal(signInA.headers.get("location"), "/?login=mua-email&welcome=1#profile");
  const member = cookie(signInA);
  const headers = { Cookie: member };
  const id = (await session(member)).viewer.id;
  const profile = await (await get("/api/profile", member)).json();
  assert.equal(profile.bindings.email, null);
  const { email } = await (await post(claimPath, {}, headers)).json();
  assert.equal(email, "preview@sjtu.edu.cn");
  assert.deepEqual(await (await post(claimPath, {}, headers)).json(), { email: null });

  const emailInput = { channel: "email", identifier: email };
  const request = await post("bindings/code/request", emailInput, headers);
  assert.equal(request.status, 200);
  const { challenge, previewCode: code } = await request.json();
  assert.equal((await post("bindings/code/verify", { ...emailInput, challenge, code }, headers)).status, 200);
  const returning = await signIn("a");
  assert.equal(returning.headers.get("location"), "/");
  assert.equal((await session(cookie(returning))).viewer.id, id);

  const virtual = await signIn("b");
  assert.equal(virtual.headers.get("location"), "/?welcome=1#profile");
  assert.deepEqual(await (await post(claimPath, {}, { Cookie: cookie(virtual) })).json(), { email: null });
});

test("Preview bindings can be removed by channel or reset while keeping original sign-ins", async (t) => {
  const origin = "http://127.0.0.1:4181";
  const { store, get, post, remove } = await loginServer(t, { origin, preview: true });
  const now = Date.now();
  const day = "2026-12-02";
  const starter = store.registerUsername({ username: "preview", nickname: "预览成员", hash: "unused" }, null, now, day);
  const owner = store.getSession(starter, now).account;
  const primaryEmail = "primary@example.test";
  const olderPhone = "+8613900139000";
  store.signInVerified(olderPhone, null, now, day);
  const memberToken = store.signInVerified(primaryEmail, null, now, day);
  const member = store.getSession(memberToken, now);
  const auth = (token) => "mianji_session_preview_4181=" + token;
  const headers = { Cookie: auth(starter) };
  const ownProfile = async (token) => (await get("/api/profile", auth(token))).json();

  const admins = new Set();
  const ownerProof = { sessionHash: store.getSession(starter, now).session.token_hash, now, admins };
  const memberProof = { sessionHash: member.session.token_hash, now, admins };
  assert.equal(store.bindContact(owner, "email", "extra@example.test", ownerProof), "ok");
  assert.equal(store.bindContact(owner, "phone", "+8613800138000", ownerProof), "ok");
  assert.equal(store.bindContact(member.account, "phone", olderPhone, memberProof), "merge");
  const { revision } = store.pendingAccountMerge(memberProof.sessionHash, now, admins);
  store.mergeAccount(memberProof.sessionHash, "current", revision, now, admins);
  assert.deepEqual((await ownProfile(memberToken)).previewUnbindable, { email: false, phone: true, qq: false, mua: false });
  store.bindOAuth(owner, { provider: "qq", subject: "extra-qq" });
  store.bindOAuth(owner, { provider: "mua", subject: "extra-mua" });
  assert.deepEqual((await ownProfile(starter)).previewUnbindable, { email: true, phone: true, qq: true, mua: true });
  assert.equal((await remove("preview/bindings/email", { Cookie: auth(memberToken) })).status, 409);
  assert.equal((await remove("preview/bindings/mua", { ...headers, Origin: "https://different.example.test" })).status, 403);

  for (const [channel, empty] of [["email", null], ["phone", null], ["qq", false], ["mua", false]]) {
    const unbound = await remove("preview/bindings/" + channel, headers);
    assert.equal(unbound.status, 200);
    const data = await unbound.json();
    assert.equal(data.bindings[channel], empty);
    assert.equal(data.previewUnbindable[channel], false);
  }
  assert.equal(store.bindContact(owner, "email", "extra@example.test", ownerProof), "ok");
  store.bindOAuth(owner, { provider: "mua", subject: "extra-mua" });
  const pending = { channel: "phone", identifier: "+8613800138000" };
  const challenge = await (await post("bindings/code/request", pending, headers)).json();
  const reset = await remove("preview/bindings", headers);
  assert.equal(reset.status, 200);
  assert.deepEqual((await reset.json()).bindings, { email: null, phone: null, qq: false, mua: false });
  assert.equal((await post("bindings/code/verify", { ...pending, challenge: challenge.challenge, code: challenge.previewCode }, headers)).status, 401);
  assert.equal((await ownProfile(starter)).profile.nickname, "预览成员");
  assert.deepEqual((await ownProfile(memberToken)).bindings, {
    email: "p•••@example.test", phone: null, qq: false, mua: false,
  });
  const regular = await loginServer(t, { origin, legacyLogin: true });
  const regularToken = regular.store.registerUsername({ username: "ordinary", nickname: "", hash: "unused" }, null, now, day);
  const cookieHeader = { Cookie: "mianji_session=" + regularToken };
  assert.equal((await regular.remove("preview/bindings", cookieHeader)).status, 404);
  assert.equal((await regular.remove("preview/bindings/qq", cookieHeader)).status, 404);
});

test("Simulated announcements can only be published from the enabled loopback preview", async (t) => {
  const origin = "http://127.0.0.1:4174";
  let pushes = 0;
  const pushPreviewRelease = () => "v1.3.0-test." + ++pushes;
  const preview = await loginServer(t, { origin, preview: true, pushPreviewRelease });
  const regular = await loginServer(t, { origin });
  const live = await loginServer(t, { origin: "https://map.example.test", preview: true, pushPreviewRelease });
  assert.equal((await preview.session()).previewReleasePush, true);
  for (const instance of [regular, live]) {
    assert.equal((await instance.session()).previewReleasePush, undefined);
    assert.equal((await instance.post("preview/release", {})).status, 404);
  }
  assert.equal((await preview.post("preview/release", {}, { Origin: "https://other.example.test" })).status, 403);
  assert.equal(pushes, 0);
  assert.deepEqual(await (await preview.post("preview/release", {})).json(), { tag: "v1.3.0-test.1" });
  assert.deepEqual(await (await preview.post("preview/release", {})).json(), { tag: "v1.3.0-test.2" });
});

test("Resetting the whole site requires an explicitly enabled loopback preview", async (t) => {
  const origin = "http://127.0.0.1:4181";
  let resets = 0;
  const resetPreviewData = () => { resets++; };
  const live = await loginServer(t, { origin: "https://map.example.test", preview: true, resetPreviewData });
  const ordinary = await loginServer(t, { origin, preview: true });
  const preview = await loginServer(t, { origin, preview: true, resetPreviewData });
  assert.equal((await live.session()).previewSiteReset, undefined);
  assert.equal((await ordinary.session()).previewSiteReset, undefined);
  assert.equal((await preview.session()).previewSiteReset, true);
  assert.equal((await live.remove("preview/site-data")).status, 404);
  assert.equal((await ordinary.remove("preview/site-data")).status, 404);
  assert.equal((await preview.remove("preview/site-data", { Origin: "https://other.example.test" })).status, 403);
  assert.equal(resets, 0);
  const response = await preview.remove("preview/site-data");
  assert.equal(response.status, 200);
  assert.equal(resets, 1);
  const cookies = response.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every((value) => value.includes("Max-Age=0")));
});
