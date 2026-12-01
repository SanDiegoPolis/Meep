import { $, api, button, el } from "./ui.js";

export function renderLogin(main, session, onDemoLogin, onLogin) {
  const page = el("section", "auth-page");
  const card = el("section", "login-card");
  const title = el("h1", "", session.demo ? "体验面基地图" : "登录面基地图");
  const actions = el("div", "login-actions login-methods");
  card.append(title, actions);
  page.append(card);
  main.replaceChildren(page);

  if (session.demo) {
    for (const [account, label, type] of [
      ["member", "体验成员", "primary"], ["admin", "体验管理员", "secondary"],
    ]) {
      const control = button(label, "button " + type);
      control.addEventListener("click", () => onDemoLogin(account, actions));
      actions.append(control);
    }
  } else {
    mountLogin(actions, session, onLogin);
  }
}

function mountLogin(actions, session, onLogin) {
  if (session.usernameLoginOrigin) {
    mountUsernameLogin(actions, session.usernameLoginOrigin, onLogin);
    if (!session.legacyLogin) {
      mountPausedLogin(actions.parentElement);
      return;
    }

    const other = el("details", "legacy-login");
    const methods = el("div", "login-actions login-methods");
    other.append(el("summary", "", "其他登录方式"), methods);
    actions.parentElement.append(other);
    mountLegacyLogin(methods, session, onLogin);
  } else if (session.legacyLogin) {
    mountLegacyLogin(actions, session, onLogin);
  } else {
    actions.append(el("p", "hint", "本站登录暂不可用。"));
  }
}

function mountPausedLogin(container) {
  const section = el("section", "paused-login");
  const title = el("p", "", "其他登录方式正在开发中");
  title.id = "paused-login-title";
  section.setAttribute("aria-labelledby", title.id);
  const methods = el("div", "paused-login-methods");
  for (const label of ["QQ 登录", "MUA 登录", "邮箱登录", "手机号登录"]) {
    const method = button(label, "button secondary small");
    method.disabled = true;
    methods.append(method);
  }
  section.append(title, methods);
  container.append(section);
}

function mountUsernameLogin(actions, origin, onLogin) {
  if (origin !== location.origin) {
    const link = el("a", "button primary", "登录或注册");
    link.href = origin + "/";
    actions.append(link);
    return;
  }

  const login = button("登录");
  const register = button("注册");
  actions.append(login, register);

  const panel = el("div", "login-panel");
  const form = el("form", "login-form");
  form.method = "post";
  form.innerHTML = `
    <label>用户名<input name="username" type="text" autocomplete="username" autocapitalize="none"
      spellcheck="false" maxlength="32" required></label>
    <label>密码<input name="password" type="password" maxlength="256" required></label>
    <div class="password-strength" data-level="0" hidden>
      <div class="password-strength-caption" role="status" aria-atomic="true">
        <span>密码强度</span><strong class="password-strength-label">待输入</strong>
      </div>
      <div class="password-strength-bars" aria-hidden="true"><span></span><span></span><span></span></div>
    </div>
    <label hidden>确认密码<input name="confirmation" type="password" autocomplete="new-password" maxlength="256"></label>
    <p class="hint username-hint" hidden>用户名用 2–16 个字符，支持汉字、英文字母、数字和下划线。密码至少 8 个字符。</p>
    <div class="login-form-error" role="alert"></div>
    <button class="button primary" type="submit"></button>`;
  panel.append(form);
  actions.parentElement.append(panel);

  const { username, password, confirmation } = form.elements;
  const submit = $("button[type='submit']", form);
  const error = $(".login-form-error", form);
  const strength = $(".password-strength", form);
  const strengthLabel = $(".password-strength-label", strength);
  let signingUp = false;

  function updateStrength() {
    strength.hidden = !signingUp || !password.value;
    if (strength.hidden) return;
    const level = String(passwordStrength(password.value));
    if (strength.dataset.level === level) return;
    strength.dataset.level = level;
    strengthLabel.textContent = ["待输入", "弱", "中", "强"][level];
  }

  function setMode(createAccount, focus = true) {
    signingUp = createAccount;
    login.setAttribute("aria-pressed", String(!signingUp));
    register.setAttribute("aria-pressed", String(signingUp));
    form.action = signingUp ? "/api/register/password" : "/api/login/password";
    password.autocomplete = signingUp ? "new-password" : "current-password";
    password.minLength = signingUp ? 8 : 0;
    password.value = confirmation.value = "";
    updateStrength();
    confirmation.closest("label").hidden = !signingUp;
    confirmation.required = signingUp;
    $(".username-hint", form).hidden = !signingUp;
    error.textContent = "";
    submit.textContent = signingUp ? "注册并登录" : "登录";
    if (focus) username.focus({ preventScroll: true });
  }

  password.addEventListener("input", updateStrength);
  password.addEventListener("change", updateStrength);
  login.addEventListener("click", () => { if (signingUp) setMode(false); });
  register.addEventListener("click", () => { if (!signingUp) setMode(true); });
  setMode(false, false);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    error.textContent = "";
    if (signingUp && password.value !== confirmation.value) {
      error.textContent = "两次输入的密码不一致。";
      confirmation.focus();
      return;
    }
    submit.disabled = login.disabled = register.disabled = true;
    try {
      await onLogin(new URL(form.action).pathname, { username: username.value, password: password.value });
    } catch (failure) {
      error.textContent = failure.message;
    } finally {
      submit.disabled = login.disabled = register.disabled = false;
    }
  });
}

function passwordStrength(password) {
  if (!password) return 0;

  const length = [...password].length;
  const distinct = new Set(password.toLowerCase()).size;
  const common = /^(?:\p{N}+|(?:password|qwerty|admin|letmein|iloveyou|abcdef)[\p{N}\p{P}\p{S}]*)$/iu;
  if (length < 8 || distinct < 4 || common.test(password) || /^(.*\S)\1+$/u.test(password)) return 1;

  const types = [/\p{Ll}/u, /\p{Lu}/u, /\p{N}/u, /[\p{P}\p{S}]/u]
    .filter((pattern) => pattern.test(password)).length;
  return (length >= 16 && distinct >= 10) || (length >= 12 && distinct >= 8 && types >= 3) ? 3 : 2;
}

function mountLegacyLogin(actions, session, onLogin) {
  const { codeLogin, passwordLogin, passwordLoginOrigin, providers } = session;
  const panels = new Map();
  let unavailable = false;

  for (const [channel, label] of [["email", "邮箱"], ["phone", "手机号"]]) {
    const passwordOrigin = passwordLogin[channel] ? passwordLoginOrigin : null;
    const origin = codeLogin[channel] ? codeLogin.origin : passwordOrigin;
    if (origin && origin !== location.origin) {
      const link = el("a", "button secondary", label + "登录");
      link.href = origin + "/";
      actions.append(link);
      continue;
    }
    const control = button(label + "登录");
    control.disabled = !origin;
    unavailable ||= !origin;
    actions.append(control);
    if (!origin) continue;

    const panel = el("div", "login-panel");
    panel.id = channel + "-login";
    panel.hidden = true;
    const modes = [];
    if (codeLogin[channel]) modes.push(loginForm(channel, label, false, onLogin));
    if (passwordOrigin) modes.push(loginForm(channel, label, true, onLogin));
    if (modes.length === 2) {
      const switchMode = button("使用密码登录", "button quiet small login-mode");
      modes[1].hidden = true;
      switchMode.addEventListener("click", () => {
        const usePassword = modes[1].hidden;
        modes[0].hidden = usePassword;
        modes[1].hidden = !usePassword;
        switchMode.textContent = usePassword ? "使用验证码登录" : "使用密码登录";
        $("form:not([hidden]) input", panel).focus({ preventScroll: true });
      });
      panel.append(...modes, switchMode);
    } else {
      panel.append(...modes);
    }
    actions.parentElement.append(panel);
    panels.set(control, panel);
    control.setAttribute("aria-controls", panel.id);
    control.setAttribute("aria-expanded", "false");
    control.addEventListener("click", () => {
      const open = panel.hidden;
      for (const [otherControl, otherPanel] of panels) {
        otherPanel.hidden = !open || otherPanel !== panel;
        otherControl.setAttribute("aria-expanded", String(!otherPanel.hidden));
      }
      if (open) $("form:not([hidden]) input", panel).focus({ preventScroll: true });
    });
  }

  for (const [provider, label] of [["qq", "QQ 登录"], ["mua", "MUA 登录"]]) {
    const control = providers[provider] ? el("a", "button secondary", label) : button(label);
    if (providers[provider]) control.href = "/auth/" + provider + "/start";
    else control.disabled = true;
    unavailable ||= control.disabled === true;
    actions.append(control);
  }
  if (codeLogin.preview) {
    actions.before(el("p", "", "本机预览 · 页面显示验证码，QQ 和 MUA 使用测试账号。重启会清空数据。"));
  } else if (codeLogin.liveTest) {
    actions.before(el("p", "", "本机投递实测 · 请从邮箱或短信获取验证码。账号在重启后清空。"));
  } else if (unavailable) {
    actions.before(el("p", "", "灰色的登录方式尚未开通。"));
  }
}

export function bindingCodeForm(channel, label, onVerify) {
  return loginForm(channel, label, false, onVerify, { binding: true });
}

function loginForm(channel, label, password, onLogin, { binding = false } = {}) {
  const form = el("form", "login-form");
  form.method = "post";
  const codePath = binding ? "/api/bindings/code" : "/api/login/code";
  const path = password ? "/api/login/password" : codePath + "/verify";
  form.action = path;
  const email = channel === "email";
  const inputMode = email ? "email" : "tel";
  form.innerHTML = `
    <label>${label}<input name="identifier" type="${email && password ? "text" : inputMode}" inputmode="${inputMode}"
      autocomplete="${password ? "username" : inputMode}" maxlength="${email ? 254 : 32}"
      autocapitalize="none" spellcheck="false" required></label>
    ${password ? `<label>密码<input name="password" type="password" autocomplete="current-password"
      maxlength="256" required></label>` : `
    <div class="login-code-row">
      <label>验证码<input name="code" inputmode="numeric" autocomplete="one-time-code"
        maxlength="6" pattern="[0-9]{6}" required></label>
      <button class="button secondary" type="button">获取验证码</button>
    </div>
    <p class="login-code-status" role="status"></p>
    ${binding ? "" : '<p class="hint">首次验证成功后自动注册。</p>'}`}
    <div class="login-form-error" role="alert"></div>
    <button class="button primary" type="submit">${password ? "登录" : binding ? "验证并绑定" : "验证并登录"}</button>`;
  const { identifier, code } = form.elements;
  const submit = $("button[type='submit']", form);
  const error = $(".login-form-error", form);
  const send = $("button[type='button']", form);
  const status = $(".login-code-status", form);
  let challenge;
  let sending = false;
  let submitting = false;

  if (send) {
    submit.disabled = true;
    identifier.addEventListener("input", () => {
      challenge = undefined;
      code.value = "";
      error.textContent = "";
      status.textContent = "";
      submit.disabled = true;
    });
    send.addEventListener("click", async () => {
      if (!identifier.reportValidity() || sending || submitting) return;
      sending = true;
      identifier.readOnly = true;
      send.disabled = true;
      submit.disabled = true;
      error.textContent = "";
      try {
        const result = await api(codePath + "/request", "POST", { channel, identifier: identifier.value });
        challenge = result.challenge;
        code.value = "";
        status.textContent = result.previewCode
          ? "本机测试验证码：" + result.previewCode
          : "验证码已发送，五分钟内有效。";
        if (form.checkVisibility()) code.focus({ preventScroll: true });
      } catch (failure) {
        error.textContent = failure.message;
      } finally {
        sending = false;
        identifier.readOnly = false;
        send.disabled = false;
        submit.disabled = !challenge;
      }
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const credentials = Object.fromEntries(new FormData(form));
    submitting = true;
    submit.disabled = true;
    identifier.readOnly = true;
    if (code) code.readOnly = true;
    if (send) send.disabled = true;
    error.textContent = "";
    try {
      await onLogin(path, password ? credentials : { ...credentials, channel, challenge });
    } catch (failure) {
      error.textContent = failure.message;
    } finally {
      submitting = false;
      submit.disabled = false;
      identifier.readOnly = false;
      if (code) code.readOnly = false;
      if (send) send.disabled = false;
    }
  });
  return form;
}
