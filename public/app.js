import { $, api, avatar, button, cityLabel, el, icon, notify } from "./ui.js";
import { chooseMergedAccount } from "./account-merge.js";
import { mountMap } from "./map.js";
import { renderAdmin, renderProfile } from "./forms.js";
import { renderTrips } from "./trips.js";

const main = $("#main");
const dialog = $("#location-dialog");
let session;
let map;
let profilePage;
let renderId = 0;
let onboarding = false;
let waitingForSignInNotices = false;

window.addEventListener("hashchange", () => {
  if (session && location.hash !== "#main") void renderPage();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) void map?.refresh(); });
setInterval(() => { if (!document.hidden) void map?.refresh(); }, 20000);

void boot();

async function boot() {
  try {
    session = await readSession();
    const destination = new URL(location.href);
    if (!session.viewer) {
      destination.searchParams.delete("welcome");
      history.replaceState(null, "", destination.pathname + destination.search + destination.hash);
      await renderPage();
      await showAuthResult();
      return;
    }
    const newMember = destination.searchParams.get("welcome") === "1";
    const fromHome = !destination.hash || destination.hash === "#map";
    const auth = destination.searchParams;
    const oauthReturn = auth.has("binding") || auth.has("qqAvatar") || auth.get("login") === "mua-email";
    if (newMember || oauthReturn || (session.muaSchoolSuggestion && fromHome)) destination.hash = "profile";
    waitingForSignInNotices = Boolean(session.muaSchoolSuggestion || oauthReturn);
    await enterSignedInPage(destination, { newMember, homeFirst: newMember || oauthReturn || fromHome });
  } catch {
    main.replaceChildren(el("p", "notice", "页面加载失败，请刷新后重试。"));
  }
}

async function enterSignedInPage(destination, { newMember = false, homeFirst = true } = {}) {
  const viewer = session.viewer;
  const home = new URL(destination);
  home.hash = "map";
  let homeRendered = false;
  async function showHome() {
    if (homeRendered && map && location.hash === "#map") return;
    history.replaceState(null, "", home.pathname + home.search + home.hash);
    await renderPage();
    homeRendered = true;
  }

  if (homeFirst) await showHome();
  await checkReleaseAnnouncement(showHome);
  if (session.viewer !== viewer) return;

  destination.searchParams.delete("welcome");
  history.replaceState(null, "", destination.pathname + destination.search + destination.hash);
  onboarding = newMember;
  if (!map || (destination.hash && destination.hash !== "#map")) await renderPage();
  if (!onboarding) await showSignInNotices();
}

async function showSignInNotices() {
  const emailFormOpened = await showAuthResult();
  if (waitingForSignInNotices) {
    waitingForSignInNotices = false;
    if (profilePage && session.muaSchoolSuggestion) {
      const latest = await readSession();
      if (latest.viewer?.id === session.viewer?.id) {
        session.muaSchoolSuggestion = latest.muaSchoolSuggestion;
        profilePage?.showSchoolSuggestion(session.muaSchoolSuggestion, !emailFormOpened);
      }
    }
  }
  if (!$(".school-suggestion", main)) showLocationPrompt();
}

async function checkReleaseAnnouncement(beforeDisplay) {
  const accountId = session.viewer?.id;
  if (!accountId || onboarding || dialog.open) return;
  try {
    const { releases } = await api("/api/releases/announcement", "POST");
    if (!releases.length || session.viewer?.id !== accountId) return;
    await beforeDisplay?.();
    if (session.viewer?.id === accountId) await showReleaseAnnouncement(releases);
  } catch {
    // A temporary announcement failure should not interrupt the rest of the site.
  }
}

function showReleaseAnnouncement(releases) {
  const popup = el("dialog", "location-dialog release-preview");
  const title = el("h2", "", "面基地图更新了");
  title.id = "release-preview-title";
  popup.setAttribute("aria-labelledby", title.id);
  const track = el("div", "release-preview-pages");
  const pages = releases.map(({ tag, notes }) => {
    const page = el("section", "release-preview-page");
    page.setAttribute("aria-label", "版本 " + tag);
    const label = el("div", "release-preview-label");
    label.append(el("span", "", "更新公告"), el("span", "badge", tag));
    page.append(label);
    if (notes.length) {
      const list = el("ul", "release-preview-notes");
      for (const note of notes) list.append(el("li", "", note));
      page.append(list);
    }
    track.append(page);
    return page;
  });
  popup.append(title, track);

  const actions = el("div", "dialog-actions");
  const details = el("a", "button secondary", "查看发布说明");
  details.href = releases[0].url;
  details.target = "_blank";
  details.rel = "noopener noreferrer";
  details.addEventListener("click", () => popup.close());
  const dismiss = button("知道了", "button primary");
  dismiss.autofocus = true;
  dismiss.addEventListener("click", () => popup.close());
  actions.append(details, dismiss);

  if (pages.length > 1) {
    let active = 0;
    const navigation = el("div", "release-preview-navigation");
    const newer = button("←", "button secondary small");
    const older = button("→", "button secondary small");
    newer.setAttribute("aria-label", "查看较新的版本");
    older.setAttribute("aria-label", "查看较旧的版本");
    const count = el("span", "hint");
    count.setAttribute("role", "status");
    navigation.append(newer, count, older);
    popup.append(navigation);
    newer.addEventListener("click", () => turn(-1));
    older.addEventListener("click", () => turn(1));
    popup.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      turn(event.key === "ArrowLeft" ? -1 : 1);
    });
    track.addEventListener("scroll", () => {
      if (track.clientWidth) update(Math.round(track.scrollLeft / track.clientWidth));
    }, { passive: true });
    update(0);

    function turn(direction) {
      const page = Math.max(0, Math.min(pages.length - 1, active + direction));
      const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
      track.scrollTo({ left: page * track.clientWidth, behavior: reducedMotion ? "instant" : "smooth" });
    }

    function update(index) {
      active = Math.max(0, Math.min(pages.length - 1, index));
      for (const [position, page] of pages.entries()) page.setAttribute("aria-hidden", String(position !== active));
      newer.disabled = active === 0;
      older.disabled = active === pages.length - 1;
      count.textContent = (active + 1) + " / " + pages.length;
      details.href = releases[active].url;
    }
  }
  popup.append(actions);
  return new Promise((resolve) => {
    popup.addEventListener("close", () => {
      popup.remove();
      resolve();
    }, { once: true });
    document.body.append(popup);
    popup.showModal();
  });
}

async function renderPage({ focusSchoolSuggestion = false } = {}) {
  const id = ++renderId;
  map?.dispose();
  map = null;
  profilePage?.dispose();
  profilePage = undefined;
  const requested = location.hash.slice(1);
  const viewer = session.viewer;
  const view = viewer && ["profile", "trips"].includes(requested) ? requested
    : viewer?.admin && requested === "admin" ? "admin" : "map";
  if (view !== "profile") onboarding = false;
  renderHeader(view);
  window.scrollTo(0, 0);
  document.title = "面基地图 · " + ({ map: "世界地图", profile: "个人资料", trips: "外出计划", admin: "管理面板" })[view];
  if (view === "map") {
    map = mountMap(main, session, loginDemo, resetSession, async (path, credentials) => {
      const { newMember } = await api(path, "POST", credentials);
      await resetSession({ signedIn: true, newMember });
    });
    return;
  }
  main.replaceChildren(el("p", "loading", "正在加载…"));
  try {
    const data = await api("/api/" + view);
    if (id !== renderId) return;
    if (view === "profile") profilePage = renderProfile(main, data, session, (saved) => {
      if (viewer !== session.viewer) return;
      viewer.nickname = saved.profile.nickname;
      viewer.avatar = saved.avatar;
      viewer.status = saved.profile.status;
      if (id === renderId) {
        onboarding = false;
        renderHeader("profile");
      }
      notify("资料已保存");
    }, {
      onboarding,
      onContactMerge: confirmAccountMerge,
      focusSchoolSuggestion,
      schoolSuggestion: onboarding || waitingForSignInNotices ? null : session.muaSchoolSuggestion,
      async onSchoolSuggestion(accepted, current) {
        const result = await api("/api/profile/school-suggestion", "POST", { accepted, current });
        if (viewer === session.viewer) {
          session.muaSchoolSuggestion = null;
          showLocationPrompt();
        }
        return result.school;
      },
      onGuideEnd: () => {
        onboarding = false;
        void showSignInNotices().catch((error) => notify(error.message, true));
      },
    });
    else if (view === "trips") renderTrips(main, data, session.day, resetSession);
    else renderAdmin(main, data, session.fields);
  } catch (error) {
    if (id !== renderId) return;
    if (error.status === 401) return resetSession();
    main.replaceChildren(el("p", "notice", error.message));
  }
}

function renderHeader(view) {
  const viewer = session.viewer;
  for (const link of document.querySelectorAll("[data-view]")) {
    const target = link.dataset.view;
    link.hidden = (target !== "map" && !viewer) || (target === "admin" && !viewer?.admin);
    if (target === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const account = $("#account");
  account.replaceChildren();
  if (session.demo) account.append(el("span", "demo-tag", "本机演示"));
  if (viewer) {
    const label = el("a", "account-link");
    label.href = "#profile";
    label.append(avatar(viewer, "tiny-avatar"), el("span", "account-name", viewer.nickname || "我的资料"));
    const logout = button("退出", "button quiet small");
    logout.addEventListener("click", async () => {
      logout.disabled = true;
      try {
        await api("/api/logout", "POST");
        await resetSession();
      } catch (error) {
        if (error.status === 401) await resetSession();
        else notify(error.message, true);
      } finally {
        logout.disabled = false;
      }
    });
    account.append(label, logout);
  } else {
    const login = button("成员登录", "button secondary small");
    login.addEventListener("click", () => {
      ($("#login .login-panel:not([hidden]) .login-form:not([hidden]) input")
        ?? $("#login .button:not(:disabled)"))?.focus({ preventScroll: true });
    });
    account.append(login);
  }
  if (session.previewReleasePush) {
    const push = button("推送测试公告", "button secondary small");
    push.addEventListener("click", () => void publishPreviewAnnouncement(push));
    account.append(push);
  }
  if (session.previewSiteReset) {
    const reset = button("重置测试站", "button secondary small");
    reset.addEventListener("click", showPreviewSiteReset);
    account.append(reset);
  }
}

async function publishPreviewAnnouncement(control) {
  control.disabled = true;
  try {
    const { tag } = await api("/api/preview/release", "POST");
    if (session.viewer && map) await checkReleaseAnnouncement();
    else notify("已推送测试公告 " + tag + "。登录或刷新后可查看。");
  } catch (error) {
    notify(error.message, true);
  } finally {
    control.disabled = false;
  }
}

function showPreviewSiteReset() {
  const popup = el("dialog", "location-dialog");
  const title = el("h2", "", "重置整个测试站？");
  title.id = "preview-site-reset-title";
  popup.setAttribute("aria-labelledby", title.id);
  const description = el("p", "", "测试账号、绑定、个人资料、行程和公告已读记录都会清空，然后恢复初始演示数据。");
  const actions = el("div", "dialog-actions");
  const cancel = button("取消");
  const confirm = button("确认重置", "button primary");
  const error = el("p", "error binding-error");
  error.setAttribute("role", "alert");
  cancel.autofocus = true;
  cancel.addEventListener("click", () => popup.close());
  confirm.addEventListener("click", async () => {
    confirm.disabled = cancel.disabled = true;
    error.textContent = "";
    try {
      await api("/api/preview/site-data", "DELETE");
      history.replaceState(null, "", "/#map");
      location.reload();
    } catch (failure) {
      error.textContent = failure.message;
      confirm.disabled = cancel.disabled = false;
    }
  });
  popup.addEventListener("cancel", (event) => {
    if (confirm.disabled) event.preventDefault();
  });
  popup.addEventListener("close", () => popup.remove(), { once: true });
  actions.append(cancel, confirm);
  popup.append(title, description, error, actions);
  document.body.append(popup);
  popup.showModal();
}

async function loginDemo(account, actions) {
  const buttons = [...actions.querySelectorAll("button")];
  buttons.forEach((control) => control.disabled = true);
  try {
    await api("/api/demo", "POST", { account });
    await resetSession({ signedIn: true });
  } catch (error) {
    notify(error.message, true);
  } finally {
    buttons.forEach((control) => control.disabled = false);
  }
}

async function resetSession({ signedIn = false, newMember = false } = {}) {
  session = await readSession();
  onboarding = false;
  waitingForSignInNotices = false;
  if (signedIn && session.viewer) {
    const destination = new URL(newMember ? "/?welcome=1#profile" : "/#map", location.origin);
    await enterSignedInPage(destination, { newMember });
    return;
  }
  history.replaceState(null, "", "/#map");
  await renderPage();
}

function readSession() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return api("/api/session?zone=" + encodeURIComponent(zone));
}

async function confirmAccountMerge() {
  const preview = await api("/api/bindings/merge");
  if (!await chooseMergedAccount(preview)) return false;
  session = await readSession();
  await renderPage({ focusSchoolSuggestion: true });
  notify("账号已合并");
  return preview.provider;
}

async function showAuthResult() {
  const query = new URLSearchParams(location.search);
  const sync = query.get("qqAvatar");
  const binding = query.get("binding");
  const login = query.get("login");
  const code = binding || sync || login;
  if (!code) return;
  if (binding === "merge" || binding === "email" || login === "mua-email") {
    let emailFormOpened = false;
    try {
      if (binding === "email") notify("MUA 已绑定");
      if (binding !== "merge" || await confirmAccountMerge() === "mua") {
        emailFormOpened = await offerMuaEmailBinding();
      }
    } catch (error) {
      notify(error.message, true);
    }
    history.replaceState(null, "", location.pathname + location.hash);
    return emailFormOpened;
  }
  const messages = binding ? {
    ok: "账号已绑定",
    expired: "本次绑定已失效，请重新发起。",
    denied: "授权未完成，可以重新发起绑定。",
    conflict: "该登录方式已绑定到账号，无法重复绑定。",
    failed: "绑定失败，请稍后再试。",
  } : sync ? {
    ok: "QQ 头像已同步",
    expired: "同步授权已过期，请重新发起。",
    denied: "QQ 授权未完成，头像未更新。",
    failed: "同步 QQ 头像失败，请稍后重试。",
    mismatch: "请授权登录本站时使用的 QQ 账号。",
    missing: "QQ 没有返回可用的头像。",
  } : {
    expired: "这次授权已过期，请从本站重新登录。",
    denied: "授权未完成，请重新登录。",
    failed: "身份提供方登录失败，请重试或联系站点管理员。",
    unavailable: "该登录方式尚未配置。",
  };
  if (Object.hasOwn(messages, code)) notify(messages[code], code !== "ok");
  history.replaceState(null, "", location.pathname + location.hash);
}

async function offerMuaEmailBinding() {
  const { email } = await api("/api/bindings/mua/email/claim", "POST");
  if (!email) return false;

  const popup = el("dialog", "location-dialog");
  const title = el("h2", "", "同时绑定 MUA 注册邮箱？");
  title.id = "mua-email-binding-title";
  popup.setAttribute("aria-labelledby", title.id);
  const address = el("p", "", email);
  const description = el("p", "hint", "验证后，你也可以用这个邮箱登录。");
  const actions = el("div", "dialog-actions");
  const skip = button("跳过");
  const proceed = button("绑定邮箱", "button primary");
  skip.autofocus = true;
  skip.addEventListener("click", () => popup.close());
  proceed.addEventListener("click", () => popup.close("verify"));
  actions.append(skip, proceed);
  popup.append(title, address, description, actions);
  document.body.append(popup);
  await new Promise((resolve) => {
    popup.addEventListener("close", resolve, { once: true });
    popup.showModal();
  });
  popup.remove();
  return popup.returnValue === "verify" && Boolean(profilePage?.showMuaEmailBinding?.(email));
}

function showLocationPrompt() {
  const pending = session.prompt;
  if (!pending?.observed || !pending.expected || dialog.open) return;
  dialog.innerHTML = `
    <div class="eyebrow">${icon("pin")} 登录地点提醒</div>
    <h2 id="dialog-title">临时更新地图地点？</h2>
    <p class="prompt-cities"></p>
    <p class="hint prompt-duration"></p>
    <div class="dialog-actions">
      <button type="button" class="button secondary" autofocus>保持原地</button>
      <button type="button" class="button primary">更新地点</button>
    </div>`;
  $(".prompt-cities", dialog).textContent =
    "本次登录识别为 " + cityLabel(pending.observed) + "，今天的地点时段设在 " + cityLabel(pending.expected) + "。";
  $(".prompt-duration", dialog).textContent = "确认后立即切换，" + pending.days + " 天后恢复按资料显示。";
  const keep = $(".secondary", dialog);
  const accept = $(".primary", dialog);
  keep.addEventListener("click", () => answer(false));
  accept.addEventListener("click", () => answer(true));
  dialog.oncancel = (event) => { event.preventDefault(); void answer(false); };
  dialog.showModal();

  async function answer(accepted) {
    if (accept.disabled) return;
    keep.disabled = accept.disabled = true;
    try {
      await api("/api/prompt", "POST", { accepted });
      session.prompt = null;
      dialog.close();
      if (accepted) {
        notify("地图地点已临时更新到 " + pending.observed.name);
        if (map) await map.refresh();
        else await renderPage();
      }
    } catch (error) {
      if (error.status === 409) dialog.close();
      notify(error.message, true);
    } finally {
      keep.disabled = accept.disabled = false;
    }
  }
}
