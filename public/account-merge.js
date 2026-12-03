import { api, button, cityLabel, el, statusLabels } from "./ui.js";

export function chooseMergedAccount({ current, source, provider, revision }) {
  const providerLabel = { email: "邮箱", phone: "手机号", qq: "QQ", mua: "MUA" }[provider];
  const dialog = el("dialog", "location-dialog account-merge-dialog");
  const title = el("h2", "", "合并账号");
  title.id = "account-merge-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const intro = el("p", "", "这个 " + providerLabel + " 已有一份资料。请选择合并后使用哪一份。");
  const options = el("fieldset", "merge-options");
  options.setAttribute("aria-label", "合并后使用的资料");
  options.append(
    accountOption("current", "当前账号的资料", current),
    accountOption("source", providerLabel + " 账号的资料", source),
  );
  const note = el("p", "hint", "合并后可用两边的登录方式登录同一个账号。两边的外出计划会合并，头像和其他资料按你的选择保留。");
  const error = el("p", "merge-error");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const actions = el("div", "dialog-actions");
  const cancel = button("取消");
  cancel.autofocus = true;
  const confirm = button("确认合并", "button primary");
  confirm.disabled = true;
  actions.append(cancel, confirm);
  dialog.append(title, intro, options, note, error, actions);
  document.body.append(dialog);
  dialog.showModal();

  return new Promise((resolve) => {
    let merged = false;
    let busy = false;
    let selection;
    options.addEventListener("change", (event) => {
      selection = event.target.value;
      confirm.disabled = false;
    });
    cancel.addEventListener("click", () => void submit(false));
    confirm.addEventListener("click", () => void submit(true));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      void submit(false);
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(merged);
    }, { once: true });

    async function submit(accepted) {
      if (busy || (accepted && !selection)) return;
      busy = options.disabled = cancel.disabled = confirm.disabled = true;
      error.hidden = true;
      try {
        if (accepted) await api("/api/bindings/merge", "POST", { choice: selection, revision });
        else await api("/api/bindings/merge", "DELETE");
        merged = accepted;
        dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      } finally {
        busy = options.disabled = cancel.disabled = false;
        confirm.disabled = !selection;
      }
    }
  });
}

function accountOption(value, label, profile) {
  const option = el("div", "merge-option");
  const heading = el("label", "merge-choice");
  const input = el("input");
  input.type = "radio";
  input.name = "account-profile";
  input.value = value;
  heading.append(input, el("strong", "", label));
  const details = el("dl", "merge-details");
  const nickname = profile.details.find(({ key }) => key === "nickname")?.value;
  const fields = [
    { label: "昵称", value: nickname || "未填写" },
    ...profile.details.filter(({ key }) => key !== "nickname"),
    { label: "老家", value: cityLabel(profile.home) || "未设置" },
    { label: "常驻地", value: cityLabel(profile.residence) || "未设置" },
    { label: "地图状态", value: statusLabels[profile.status] },
    { label: "头像", value: profile.hasAvatar ? "已设置" : "未设置" },
    { label: "外出计划", value: profile.tripCount + " 条" },
  ];
  for (const field of fields) details.append(el("dt", "", field.label), el("dd", "", field.value));
  option.append(heading, details);
  return option;
}
