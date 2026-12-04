import { Buffer } from "node:buffer";
import { avatarBase64Limit, decodeAvatar } from "./avatar.js";
import { activeOverride, calendar, mapCity, nextTripPeriod } from "./location.js";
import { fields, HttpError, maxScheduleRules, personalVisibility, publicFields, selectedClubRole, validateProfile, validateSettings, validateTripPlan } from "./profile.js";
import { digest, nonce, validNonce } from "./tokens.js";
import { demoLogins, previewAuthorization } from "./demo.js";
import { loginIdentifier, passwordAuthentication } from "./password.js";
import { createVerification } from "./verification.js";

export function createRequestHandler({
  store, cities, providers, geo, origin, timeZone, admins, delivery, assets,
  preview = false, liveTest = false, demo = false, legacyLogin = preview || liveTest,
  localEmailVerification = false, resetPreviewData, pushPreviewRelease, clock = Date.now, releaseFeed,
}) {
  const today = calendar(timeZone);
  const secure = origin.startsWith("https:");
  const passwords = passwordAuthentication(store);
  const appUrl = new URL(origin);
  const local = appUrl.protocol === "http:" && appUrl.hostname === "127.0.0.1";
  const localPreview = local && preview;
  const canResetPreview = localPreview && typeof resetPreviewData === "function";
  const canPushPreviewRelease = localPreview && typeof pushPreviewRelease === "function";
  const localLiveTest = local && liveTest && !localPreview;
  const usernameLogin = !demo && !liveTest
    && (preview ? localPreview : secure || ["127.0.0.1", "[::1]", "localhost"].includes(appUrl.hostname));
  const allowLocalEmail = local && usernameLogin && localEmailVerification;
  const allowedDelivery = secure || localLiveTest ? delivery : { email: allowLocalEmail ? delivery?.email : undefined };
  const verification = createVerification(legacyLogin ? allowedDelivery : {}, localPreview, clock);
  const mergeEnabled = { ...verification.enabled, qq: Boolean(providers.qq), mua: Boolean(providers.mua) };
  const pendingMuaEmails = new Map();
  const muaSchoolSuggestions = new Map();
  const cookieSuffix = localPreview || localLiveTest ? (localPreview ? "_preview_" : "_live_test_") + (appUrl.port || "80") : "";
  const cookiePrefix = secure ? "__Host-" : "";
  const sessionCookie = cookiePrefix + "mianji_session" + cookieSuffix;
  const oauthCookie = cookiePrefix + "mianji_oauth" + cookieSuffix;
  return async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "geolocation=(self), camera=(), microphone=()");
    res.setHeader("Content-Security-Policy",
      "default-src 'self'; img-src 'self' https: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader("Cache-Control", "no-store");
    try {
      const url = new URL(req.url, origin);
      if (url.origin !== origin) throw new HttpError(400, "请求地址无效。");
      const path = url.pathname;
      const method = req.method;
      if (assets.has(path) && (method === "GET" || method === "HEAD")) {
        const asset = assets.get(path);
        res.writeHead(200, { "Content-Type": asset.type });
        return res.end(method === "HEAD" ? undefined : asset.data);
      }

      const token = cookieValue(req, sessionCookie);
      const now = clock();
      const day = today(now);
      const auth = /^\/auth\/(qq|mua)\/(start|callback)$/.exec(path);
      if (method === "GET" && auth) return await oauth(req, res, url, auth[1], auth[2], token, now);
      const testAuth = /^\/auth\/preview\/(qq|mua)$/.exec(path);
      if (verification.preview && method === "GET" && testAuth) {
        const state = url.searchParams.get("state");
        if (!validNonce(state)) throw new HttpError(400, "演示授权地址无效。");
        return previewAuthorization(res, testAuth[1], state);
      }

      if (path.startsWith("/api/") && method !== "GET" && req.headers.origin !== origin) {
        throw new HttpError(403, "请从本站页面提交请求。");
      }
      if (method === "POST" && path === "/api/preview/release") {
        if (!canPushPreviewRelease) throw new HttpError(404, "此功能仅在本机测试版中可用。");
        return json(res, { tag: await pushPreviewRelease() });
      }
      if (method === "DELETE" && path === "/api/preview/site-data") {
        if (!canResetPreview) throw new HttpError(404, "此功能仅在本机测试版中可用。");
        await resetPreviewData();
        res.setHeader("Set-Cookie", [cookie(sessionCookie, "", 0), cookie(oauthCookie, "", 0)]);
        return json(res, { ok: true });
      }
      if (demo && method === "POST" && path === "/api/demo") {
        const { account } = await body(req);
        if (typeof account !== "string" || !Object.hasOwn(demoLogins, account)) {
          throw new HttpError(400, "请选择演示账号。");
        }
        setSession(res, await store.signIn({
          provider: "demo", subject: account, nickname: "", avatar: null,
        }, demoLogins[account].city, now, day, token));
        return json(res, { ok: true });
      }
      if (method === "POST" && (path === "/api/login/code/request" || path === "/api/login/code/verify")) {
        if (!legacyLogin) throw new HttpError(404, "验证码登录暂未启用。");
        if (secure && req.headers["x-forwarded-proto"] !== "https") {
          throw new HttpError(403, "请通过 HTTPS 登录。");
        }
        const payload = await body(req, 4096);
        if (path.endsWith("/request")) return json(res, await verification.send(payload));

        const identifier = verification.verify(payload);
        const city = await geo.city(req);
        const signedAt = clock();
        const signedIn = await store.signInVerifiedWithStatus(identifier, city, signedAt, today(signedAt), token);
        setSession(res, signedIn.token);
        return json(res, { ok: true, newMember: signedIn.newMember });
      }
      if (method === "POST" && (path === "/api/login/password" || path === "/api/register/password")) {
        if (secure && req.headers["x-forwarded-proto"] !== "https") {
          throw new HttpError(403, "请通过 HTTPS 登录或注册。");
        }
        const credentials = await body(req, 4096);
        if (path === "/api/register/password") {
          if (!usernameLogin) throw new HttpError(404, "用户名注册暂未启用。");
          const registration = await passwords.register(credentials, clock(), req.authAddress);
          const city = await geo.city(req);
          const signedAt = clock();
          setSession(res, await store.registerUsername(registration, city, signedAt, today(signedAt), token));
          return json(res, { ok: true, newMember: true }, 201);
        }
        if (Object.hasOwn(credentials, "username")) {
          if (!usernameLogin) throw new HttpError(404, "用户名登录暂未启用。");
        } else {
          const channels = await passwordLoginChannels();
          const identifier = loginIdentifier(credentials.identifier);
          if ((!channels.email && !channels.phone)
            || (identifier && !channels[identifier.includes("@") ? "email" : "phone"])) {
            throw new HttpError(404, "该方式的密码登录暂未启用。");
          }
        }
        const identity = await passwords.verify(credentials, clock());
        const city = await geo.city(req);
        const signedAt = clock();
        setSession(res, await store.signIn(identity, city, signedAt, today(signedAt), token));
        return json(res, { ok: true });
      }

      const context = await store.getSession(token, now);
      const account = context?.account;
      const admin = account && (admins.has(accountKey(account)) || (demo && account.subject === "admin"));
      if (method === "GET" && path === "/api/session") {
        const ipCountry = await geo.country(req);
        const ownCity = account && displayedCity(account, day, now);
        const mapCountry = cities.countryView(ipCountry) ?? cities.countryView(ownCity?.cc)
          ?? cities.countryView(cities.countryAtTimeZone(url.searchParams.get("zone")));
        const pending = context && store.prompt(context, day, now);
        const passwordLogin = await passwordLoginChannels();
        const muaSchoolSuggestion = await schoolSuggestion(context, now);
        return json(res, {
          demo, legacyLogin,
          ...(canResetPreview ? { previewSiteReset: true } : {}),
          ...(canPushPreviewRelease ? { previewReleasePush: true } : {}),
          providers: { qq: legacyLogin && Boolean(providers.qq), mua: legacyLogin && Boolean(providers.mua) },
          qqAvatar: Boolean(providers.qq) && !localPreview,
          usernameLoginOrigin: usernameLogin ? origin : null,
          passwordLoginOrigin: passwordLogin.email || passwordLogin.phone ? origin : null,
          passwordLogin,
          codeLogin: { ...verification.enabled, preview: verification.preview, liveTest: localLiveTest, origin },
          fields, day, timeZone, mapCountry,
          viewer: account ? {
            id: account.id, nickname: account.profile.nickname, avatar: account.display_avatar,
            status: account.profile.status, admin: Boolean(admin),
          } : null,
          prompt: pending ? {
            observed: cities.get(pending.observed), expected: cities.get(pending.expected),
            days: (await store.settings()).overrideDays,
          } : null,
          muaSchoolSuggestion,
        });
      }
      if (!path.startsWith("/api/")) throw new HttpError(404, "页面不存在。");
      if (!context) throw new HttpError(401, "请先登录。");

      if (method === "POST" && path === "/api/releases/announcement") {
        const available = await releaseFeed?.() ?? [];
        if (!available.length) return json(res, { release: null, releases: [] });
        const claimed = new Set(await store.claimReleaseAnnouncements(
          context.session.token_hash, available.map(({ tag }) => tag), clock(),
        ));
        const releases = available.filter(({ tag }) => claimed.has(tag));
        return json(res, { release: releases[0] ?? null, releases });
      }
      if (method === "POST" && path === "/api/logout") {
        pendingMuaEmails.delete(context.session.token_hash);
        muaSchoolSuggestions.delete(context.session.token_hash);
        await store.signOut(token);
        res.setHeader("Set-Cookie", cookie(sessionCookie, "", 0));
        return json(res, { ok: true });
      }
      if (method === "POST" && path === "/api/avatar/qq/start") {
        if (!providers.qq) throw new HttpError(503, "本站还未启用 QQ 授权。");
        return json(res, { url: await startOAuth(req, res, "qq", now, { avatarSession: context.session.token_hash }) });
      }
      const previewBinding = /^\/api\/preview\/bindings(?:\/(email|phone|qq|mua))?$/.exec(path);
      if (method === "DELETE" && previewBinding) {
        if (!localPreview || !legacyLogin) throw new HttpError(404, "此功能仅在本机预览中可用。");
        const channel = previewBinding[1];
        if (channel) {
          await store.unbindPreview(account, channel, context.session.token_hash);
          pendingMuaEmails.delete(context.session.token_hash);
          if (channel === "mua") muaSchoolSuggestions.delete(context.session.token_hash);
        } else {
          await store.resetPreviewBindings();
          pendingMuaEmails.clear();
          muaSchoolSuggestions.clear();
          verification.resetPreviewRequests();
        }
        return json(res, await ownBindings(account));
      }
      if (method === "POST" && path === "/api/bindings/mua/email/claim") {
        if (!legacyLogin) throw new HttpError(404, "账号绑定暂未启用。");
        if (secure && req.headers["x-forwarded-proto"] !== "https") {
          throw new HttpError(403, "请通过 HTTPS 绑定账号。");
        }
        const hash = context.session.token_hash;
        const pending = pendingMuaEmails.get(hash);
        pendingMuaEmails.delete(hash);
        const available = pending && pending.expires > now && verification.enabled.email && providers.mua
          && await store.oauthSubject(account, "mua") === pending.subject
          && !(await store.bindings(account)).email;
        return json(res, { email: available ? pending.email : null });
      }
      const bindingProvider = /^\/api\/bindings\/(qq|mua)\/start$/.exec(path)?.[1];
      if (method === "POST" && (bindingProvider || path === "/api/bindings/code/request" || path === "/api/bindings/code/verify")) {
        if (!legacyLogin) throw new HttpError(404, "账号绑定暂未启用。");
        if (secure && req.headers["x-forwarded-proto"] !== "https") {
          throw new HttpError(403, "请通过 HTTPS 绑定账号。");
        }
        if (bindingProvider) {
          if (!providers[bindingProvider]) throw new HttpError(503, "本站尚未开通此登录方式。");
          pendingMuaEmails.delete(context.session.token_hash);
          await store.cancelAccountMerge(context.session.token_hash);
          return json(res, {
            url: await startOAuth(req, res, bindingProvider, now, { bindSession: context.session.token_hash }),
          });
        }
        const payload = await body(req, 4096);
        const current = await store.getSession(token, clock());
        if (!current) throw new HttpError(401, "请重新登录后再绑定。");
        const bindSession = current.session.token_hash;
        if (path.endsWith("/request")) return json(res, await verification.send(payload, bindSession));
        const identifier = verification.verify(payload, bindSession);
        const status = await store.bindContact(current.account, payload.channel, identifier, {
          sessionHash: bindSession, now: clock(), admins,
        });
        return json(res, status === "merge" ? { merge: true } : await ownBindings(current.account));
      }
      if (path === "/api/bindings/merge" && ["GET", "POST", "DELETE"].includes(method)) {
        if (!legacyLogin) throw new HttpError(404, "账号绑定暂未启用。");
        if (secure && req.headers["x-forwarded-proto"] !== "https") {
          throw new HttpError(403, "请通过 HTTPS 合并账号。");
        }
        const hash = context.session.token_hash;
        if (method === "DELETE") {
          const cancelledContact = await store.cancelAccountMerge(hash);
          if (!cancelledContact) {
            pendingMuaEmails.delete(hash);
            muaSchoolSuggestions.delete(hash);
          }
          return json(res, { ok: true });
        }
        if (method === "GET") {
          const { current, source, provider, revision } = await store.pendingAccountMerge(hash, clock(), admins);
          if (!mergeEnabled[provider]) throw new HttpError(503, "该登录方式暂未开通。");
          return json(res, { current: mergePreview(current), source: mergePreview(source), provider, revision });
        }
        const { choice, revision } = await body(req, 4096);
        if (!["current", "source"].includes(choice) || typeof revision !== "string") {
          throw new HttpError(400, "请选择合并后保留的资料。");
        }
        const confirmedAt = clock();
        const { provider } = await store.pendingAccountMerge(hash, confirmedAt, admins);
        if (!mergeEnabled[provider]) throw new HttpError(503, "该登录方式暂未开通。");
        await store.mergeAccount(hash, choice, revision, confirmedAt, admins);
        return json(res, { ok: true });
      }
      if (method === "POST" && path === "/api/profile/school-suggestion") {
        const { accepted, current } = await body(req, 4096);
        if (typeof accepted !== "boolean" || typeof current !== "string") {
          throw new HttpError(400, "请选择是否填写学校。");
        }
        const answeredAt = clock();
        const active = await store.getSession(token, answeredAt);
        if (!active) throw new HttpError(401, "请先登录。");
        const suggestion = await schoolSuggestion(active, answeredAt);
        if (!suggestion) throw new HttpError(409, "学校建议已失效，可以在个人资料中填写。");
        if (accepted && (suggestion.current !== current
          || !await store.saveSuggestedSchool(active.account.id, suggestion.school, current))) {
          throw new HttpError(409, "学校资料已更新，请在个人资料中确认。");
        }
        muaSchoolSuggestions.delete(active.session.token_hash);
        return json(res, { school: accepted ? suggestion.school : null });
      }
      const avatar = /^\/api\/avatars\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/.exec(path);
      if (method === "GET" && avatar) {
        const owner = await store.uploadedAvatar(avatar[1], avatar[2]);
        if (!owner || (account.id !== owner.id && (
          (!admin && owner.profile.status === "hidden") || !personalVisibility(owner.profile).avatar
          || !displayedCity(owner, day, now)
        ))) throw new HttpError(404, "头像不存在。");
        res.writeHead(200, { "Content-Type": "image/jpeg", "Cross-Origin-Resource-Policy": "same-origin" });
        return res.end(owner.image);
      }
      if (method === "GET" && path === "/api/map") {
        const settings = await store.settings();
        const ownCity = displayedCity(account, day, now);
        const cityOverview = ownCity ? {
          city: ownCity, countryView: cities.countryView(ownCity.cc), sameCityIds: [], visitors: [],
        } : null;
        const members = [];
        for (const user of await store.visibleAccounts(Boolean(admin))) {
          const city = displayedCity(user, day, now);
          const otherMember = cityOverview && user.id !== account.id && user.profile.status !== "hidden";
          const sameCity = otherMember && city?.id === ownCity.id;
          const visitPeriods = otherMember && !sameCity
            ? user.profile.rules
              .filter((rule) => rule.kind === "trip" && rule.city === ownCity.id)
              .map((rule) => nextTripPeriod(rule, day)).filter(Boolean)
            : [];
          if (!city && !visitPeriods.length) continue;

          const visible = publicFields(user.profile, settings, cities, user.display_avatar);
          if (city) members.push({ id: user.id, city, ...visible });
          if (sameCity) cityOverview.sameCityIds.push(user.id);
          if (visitPeriods.length) {
            const { nickname, status } = visible;
            visitPeriods.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
            cityOverview.visitors.push({ id: user.id, nickname, status, visitPeriods });
          }
        }
        return json(res, { members, cityOverview });
      }
      if (method === "GET" && path === "/api/cities") {
        const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
        return json(res, { cities: query ? cities.search(query) : [] });
      }
      if (method === "GET" && path === "/api/cities/detected") {
        const detected = demo ? demoLogins[account.subject]?.city : await geo.city(req);
        return json(res, { city: cities.get(detected) ?? null });
      }
      if (method === "POST" && path === "/api/cities/detected") {
        const { lat, lon } = await body(req, 4096);
        if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
          throw new HttpError(400, "定位坐标无效。");
        }
        return json(res, { city: cities.nearest(lat, lon) });
      }
      if (path === "/api/trips") {
        if (method === "GET") return json(res, ownTrips(account));
        if (method === "POST" || method === "DELETE") {
          const { revision, index, plan } = await body(req, 4096);
          const savedAt = clock();
          const current = (await store.getSession(token, savedAt))?.account;
          if (!current) throw new HttpError(401, "请先登录。");
          const trips = current.profile.rules.filter((rule) => rule.kind === "trip");
          if (revision !== tripRevision(trips)) {
            throw new HttpError(409, "外出计划已更新，请刷新页面后再试。");
          }
          if (method === "POST" && index === undefined) {
            if (current.profile.rules.length >= maxScheduleRules) {
              throw new HttpError(400, "最多可保存 " + maxScheduleRules + " 个地点时段。");
            }
            trips.push(validateTripPlan(plan, cities));
          } else {
            if (!Number.isInteger(index) || index < 0 || index >= trips.length) {
              throw new HttpError(400, "请选择要修改的外出计划。");
            }
            if (method === "DELETE") trips.splice(index, 1);
            else trips[index] = validateTripPlan(plan, cities);
          }
          const baseRules = current.profile.rules.filter((rule) => rule.kind !== "trip");
          const profile = { ...current.profile, rules: [...baseRules, ...trips] };
          const saved = await store.saveProfile(current.id, profile, today(savedAt), undefined, current.profileSnapshot);
          return json(res, ownTrips(saved));
        }
      }
      if (path === "/api/profile") {
        if (method === "GET") return json(res, await ownProfile(account, day, now));
        if (method === "PUT") {
          const payload = await body(req, 48 * 1024 + avatarBase64Limit);
          const savedAt = clock();
          const current = (await store.getSession(token, savedAt))?.account;
          if (!current) throw new HttpError(401, "请先登录。");
          const profile = validateProfile(payload, cities, current.profile, await store.settings());
          const savedDay = today(savedAt);
          const saved = await store.saveProfile(current.id, profile, savedDay, decodeAvatar(payload.avatarUpload), current.profileSnapshot);
          return json(res, await ownProfile(saved, savedDay, savedAt));
        }
      }
      if (method === "POST" && path === "/api/prompt") {
        const { accepted } = await body(req);
        if (typeof accepted !== "boolean") throw new HttpError(400, "请选择是否更新地点。");
        const answeredAt = clock();
        await store.answerPrompt(token, accepted, today(answeredAt), answeredAt);
        return json(res, { ok: true });
      }
      if (method === "DELETE" && path === "/api/override") {
        await store.endOverride(account.id);
        return json(res, { ok: true });
      }
      if (path === "/api/admin" && ["GET", "PUT"].includes(method)) {
        if (!admin) throw new HttpError(403, "需要管理员权限。");
        if (method === "PUT") {
          const payload = await body(req);
          if (!await store.getSession(token, clock())) throw new HttpError(401, "请先登录。");
          await store.saveSettings(validateSettings(payload, await store.settings()));
        }
        return json(res, await store.settings());
      }
      throw new HttpError(404, "请求的功能不存在。");
    } catch (error) {
      if (error instanceof HttpError) return json(res, { error: error.message }, error.status);
      console.error("面基地图处理请求失败", error.name, error.code ?? "");
      return json(res, { error: "请求处理失败，请稍后再试。" }, 500);
    }
  };

  function passwordLoginChannels() {
    return !demo && legacyLogin ? store.passwordLoginChannels() : { email: false, phone: false };
  }

  async function schoolSuggestion(context, now) {
    if (!context || !legacyLogin || !providers.mua) return null;
    const { account, session } = context;
    const pending = muaSchoolSuggestions.get(session.token_hash);
    const current = account.profile.school ?? "";
    if (!pending || pending.expires <= now || pending.school === current.trim()) return null;
    if (await store.oauthSubject(account, "mua") !== pending.subject || !(await store.settings()).visibility.school) return null;
    return { school: pending.school, domain: pending.domain, current };
  }

  function rememberSchoolSuggestion(identity, sessionHash, now) {
    if (identity.provider !== "mua") return;
    muaSchoolSuggestions.delete(sessionHash);
    if (!identity.schoolSuggestion) return;
    const lifetime = 10 * 60_000;
    const { school, domain } = identity.schoolSuggestion;
    const pending = { school, domain, subject: identity.subject, expires: now + lifetime };
    muaSchoolSuggestions.set(sessionHash, pending);
    setTimeout(() => {
      if (muaSchoolSuggestions.get(sessionHash) === pending) muaSchoolSuggestions.delete(sessionHash);
    }, lifetime).unref?.();
  }

  function mergePreview(account) {
    const { profile } = account;
    return {
      details: fields.filter(({ key }) => profile[key]).map(({ key, label }) => ({ key, label, value: profile[key] })),
      home: cities.get(profile.home),
      residence: cities.get(profile.residence),
      status: profile.status,
      hasAvatar: Boolean(account.display_avatar),
      tripCount: profile.rules.filter(({ kind }) => kind === "trip").length,
    };
  }

  function displayedCity(account, day, now) {
    return cities.get(mapCity(account, day, now, cities.get));
  }

  function ownTrips(account) {
    const trips = account.profile.rules.filter((rule) => rule.kind === "trip");
    return {
      revision: tripRevision(trips),
      canAdd: account.profile.rules.length < maxScheduleRules,
      trips: trips.map(({ city, start, end, annual }) => ({ city: cities.get(city), start, end, annual })),
    };
  }

  async function ownBindings(account, bindings) {
    const values = bindings ?? await store.bindings(account);
    return localPreview ? { bindings: values, previewUnbindable: await store.previewUnbindable(account) } : { bindings: values };
  }

  async function ownProfile(account, day, now) {
    const override = activeOverride(account, now, cities.get);
    return {
      profile: {
        ...account.profile,
        roleKind: selectedClubRole(account.profile),
        visibility: personalVisibility(account.profile),
        home: cities.get(account.profile.home),
        residence: cities.get(account.profile.residence),
        rules: account.profile.rules.map((rule) => rule.kind === "trip"
          ? { ...rule, city: cities.get(rule.city) } : rule),
      },
      accountKey: accountKey(account),
      ...await ownBindings(account),
      avatar: account.display_avatar,
      current: displayedCity(account, day, now),
      override: override ? { city: cities.get(override.city), expiresAt: override.expiresAt } : null,
      settings: await store.settings(),
    };
  }

  function cookie(key, value, age) {
    return key + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + age + (secure ? "; Secure" : "");
  }

  function setSession(res, token) {
    res.setHeader("Set-Cookie", cookie(sessionCookie, token, 30 * 24 * 60 * 60));
  }

  async function rememberMuaEmail(identity, context) {
    const email = loginIdentifier(identity.email);
    if (!context || !email?.includes("@") || email.endsWith(".mua") || (await store.bindings(context.account)).email) {
      return false;
    }
    const hash = context.session.token_hash;
    const lifetime = 5 * 60_000;
    const pending = { email, subject: identity.subject, expires: clock() + lifetime };
    pendingMuaEmails.set(hash, pending);
    setTimeout(() => {
      if (pendingMuaEmails.get(hash) === pending) pendingMuaEmails.delete(hash);
    }, lifetime).unref?.();
    return true;
  }

  async function startOAuth(req, res, name, now, intent) {
    const redirectUri = origin + "/auth/" + name + "/callback";
    const existing = cookieValue(req, oauthCookie);
    const browser = validNonce(existing) ? existing : nonce();
    const state = nonce();
    const { url: target, verifier } = providers[name].start(redirectUri, state);
    await store.rememberOAuth(state, browser, name, verifier, now, intent);
    res.setHeader("Set-Cookie", cookie(oauthCookie, browser, 600));
    return target;
  }

  async function oauth(req, res, url, name, action, previousToken, now) {
    const provider = providers[name];
    if (!provider) return redirect(res, "/?login=unavailable");
    if (action === "start") {
      return redirect(res, legacyLogin ? await startOAuth(req, res, name, now) : "/?login=unavailable");
    }
    const redirectUri = origin + "/auth/" + name + "/callback";
    const browser = cookieValue(req, oauthCookie);
    const flow = await store.takeOAuth(url.searchParams.get("state"), browser, name, now);
    if (!flow) return redirect(res, "/?login=expired");
    const syncing = Boolean(flow.avatar_session_hash);
    if (!legacyLogin && !syncing) return redirect(res, "/?login=unavailable");
    const binding = Boolean(flow.bind_session_hash);
    const includeEmail = name === "mua" && verification.enabled.email;
    const expectedSession = flow.bind_session_hash ?? flow.avatar_session_hash;
    const result = (status) => redirect(res, binding ? "/?binding=" + status + "#profile"
      : syncing ? "/?qqAvatar=" + status + "#profile" : "/?login=" + status);
    if (expectedSession && (await store.getSession(previousToken, now))?.session.token_hash !== expectedSession) {
      return result("expired");
    }
    const code = url.searchParams.get("code");
    if (!code || code.length > 4096 || url.searchParams.has("error")) return result("denied");
    try {
      const identity = await provider.complete(redirectUri, code, flow.verifier, { includeEmail });
      if (expectedSession) {
        const current = await store.getSession(previousToken, clock());
        if (current?.session.token_hash !== expectedSession) return result("expired");
        if (binding) {
          const status = await store.bindOAuth(current.account, identity, {
            sessionHash: expectedSession, now: clock(), admins,
          });
          rememberSchoolSuggestion(identity, expectedSession, clock());
          const offerEmail = includeEmail && await rememberMuaEmail(identity, current);
          return result(status === "ok" && offerEmail ? "email" : status);
        }
        const linkedQQ = await store.oauthSubject(current.account, "qq");
        if (linkedQQ && linkedQQ !== identity.subject) return result("mismatch");
        if (!identity.qqAvatar) return result("missing");
        await store.syncQQAvatar(current.account.id, identity.qqAvatar);
        return result("ok");
      }
      const city = await geo.city(req);
      const signedAt = clock();
      const { token: newToken, newMember } = await store.signInWithStatus(identity, city, signedAt, today(signedAt), previousToken);
      rememberSchoolSuggestion(identity, digest(newToken), signedAt);
      setSession(res, newToken);
      const next = new URL("/", origin);
      if (includeEmail && await rememberMuaEmail(identity, await store.getSession(newToken, signedAt))) {
        next.searchParams.set("login", "mua-email");
        next.hash = "profile";
      }
      if (newMember) {
        next.searchParams.set("welcome", "1");
        next.hash = "profile";
      }
      return redirect(res, next.pathname + next.search + next.hash);
    } catch (error) {
      if (binding && error instanceof HttpError && error.status === 409) return result("conflict");
      console.warn("OAuth 登录失败", name, error instanceof HttpError ? error.message : error.name);
      return result("failed");
    }
  }
}

function tripRevision(trips) {
  return digest(JSON.stringify(trips));
}

function accountKey(account) {
  return account.provider + ":" + account.subject;
}

function cookieValue(req, key) {
  const raw = req.headers.cookie ?? "";
  for (const pair of raw.split(";")) {
    const [name, value] = pair.trim().split("=", 2);
    if (name === key) return value;
  }
  return null;
}

async function body(req, limit = 48 * 1024) {
  const mediaType = req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpError(415, "请求需要 JSON 数据。");
  }
  if (Number(req.headers["content-length"]) > limit) throw new HttpError(413, "提交内容过长。");
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new HttpError(413, "提交内容过长。");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Respond with the same message for invalid JSON and unexpected shapes.
  }
  throw new HttpError(400, "提交的 JSON 格式有误。");
}

function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

function json(res, value, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}
