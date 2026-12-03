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
let waitingForAnnouncement = false;

window.addEventListener("hashchange", () => {
  if (session && location.hash !== "#main") void renderPage();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) void map?.refresh(); });
setInterval(() => { if (!document.hidden) void map?.refresh(); }, 20000);

void boot();

async function boot() {
  try {
    session = await readSession();
    const url = new URL(location.href);
    const newMember = Boolean(session.viewer && url.searchParams.get("welcome") === "1");
    if (!newMember) url.searchParams.delete("welcome");
    if (newMember || (session.muaSchoolSuggestion && (!url.hash || url.hash === "#map"))) {
      url.hash = "profile";
    }
    if (url.href !== location.href) history.replaceState(null, "", url.pathname + url.search + url.hash);
    const binding = url.searchParams.get("binding");
    waitingForAnnouncement = Boolean(session.viewer && (
      session.muaSchoolSuggestion || binding === "email" || binding === "merge" || url.searchParams.get("login") === "mua-email"
    ));
    if (newMember) {
      await showNewMemberGuide();
      return;
    }
    await renderPage();
    await showSignInNotices();
  } catch {
    main.replaceChildren(el("p", "notice", "页面加载失败，请刷新后重试。"));
  }
}

async function showNewMemberGuide() {
  const viewer = session.viewer;
  await checkReleaseAnnouncement();
  if (session.viewer !== viewer) return;
  const url = new URL(location.href);
  url.searchParams.delete("welcome");
  history.replaceState(null, "", url.pathname + url.search + url.hash);
  onboarding = true;
  await renderPage();
}

async function showSignInNotices({ announcementChecked = false } = {}) {
  const announcementFirst = waitingForAnnouncement || announcementChecked;
  if (announcementFirst) {
    if (!announcementChecked) await checkReleaseAnnouncement();
    waitingForAnnouncement = false;
    if (profilePage && session.muaSchoolSuggestion) {
      const latest = await readSession();
      if (latest.viewer?.id === session.viewer?.id) {
        session.muaSchoolSuggestion = latest.muaSchoolSuggestion;
        profilePage?.showSchoolSuggestion(session.muaSchoolSuggestion);
      }
    }
  }
  await showAuthResult();
  if (!$(".school-suggestion", main)) {
    if (announcementFirst) showLocationPrompt();
    else showStartupNotices();
  }
}

function showStartupNotices() {
  showLocationPrompt();
  void checkReleaseAnnouncement();
}

async function checkReleaseAnnouncement() {
  const accountId = session.viewer?.id;
  if (!accountId || onboarding) return;
  if (dialog.open) {
    dialog.addEventListener("close", checkReleaseAnnouncement, { once: true });
    return;
  }
  try {
    const { release } = await api("/api/releases/announcement", "POST");
    if (release && session.viewer?.id === accountId) await showReleaseAnnouncement(release);
  } catch {
    // A temporary announcement failure should not interrupt the rest of the site.
  }
}

function showReleaseAnnouncement({ tag, notes, url }) {
  const popup = el("dialog", "location-dialog release-preview");
  const title = el("h2", "", "面基地图更新了");
  title.id = "release-preview-title";
  popup.setAttribute("aria-labelledby", title.id);
  const release = el("div", "release-preview-label");
  release.append(el("span", "", "更新公告"), el("span", "badge", tag));
  popup.append(release, title);
  if (notes.length) {
    const list = el("ul", "release-preview-notes");
    for (const note of notes) list.append(el("li", "", note));
    popup.append(list);
  }
  const actions = el("div", "dialog-actions");
  const details = el("a", "button secondary", "查看发布说明");
  details.href = url;
  details.target = "_blank";
  details.rel = "noopener noreferrer";
  details.addEventListener("click", () => popup.close());
  const dismiss = button("知道了", "button primary");
  dismiss.autofocus = true;
  dismiss.addEventListener("click", () => popup.close());
  actions.append(details, dismiss);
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
      await resetSession({ newMember });
      if (!onboarding) showStartupNotices();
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
      schoolSuggestion: onboarding || waitingForAnnouncement ? null : session.muaSchoolSuggestion,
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
        void showSignInNotices({ announcementChecked: true }).catch((error) => notify(error.message, true));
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
  if (session.previewSiteReset) {
    const reset = button("重置测试站", "button secondary small");
    reset.addEventListener("click", showPreviewSiteReset);
    account.append(reset);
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
    await resetSession();
    showStartupNotices();
  } catch (error) {
    notify(error.message, true);
  } finally {
    buttons.forEach((control) => control.disabled = false);
  }
}

async function resetSession({ newMember = false } = {}) {
  session = await readSession();
  onboarding = false;
  waitingForAnnouncement = false;
  const needsGuide = newMember && Boolean(session.viewer);
  history.replaceState(null, "", needsGuide ? "/?welcome=1#profile" : "/#map");
  if (needsGuide) await showNewMemberGuide();
  else await renderPage();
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
  if (preview.provider === "mua") await offerMuaEmailBinding();
  return true;
}

async function showAuthResult() {
  const query = new URLSearchParams(location.search);
  const sync = query.get("qqAvatar");
  const binding = query.get("binding");
  const login = query.get("login");
  const code = binding || sync || login;
  if (!code) return;
  if (binding === "merge") {
    try {
      await confirmAccountMerge();
    } catch (error) {
      notify(error.message, true);
    }
    history.replaceState(null, "", location.pathname + location.hash);
    return;
  }
  if (binding === "email" || login === "mua-email") {
    if (binding === "email") notify("MUA 已绑定");
    try {
      await offerMuaEmailBinding();
    } catch (error) {
      notify(error.message, true);
    }
    history.replaceState(null, "", location.pathname + location.hash);
    return;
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
  if (!email) return;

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
  if (popup.returnValue === "verify") profilePage?.showMuaEmailBinding?.(email);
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
