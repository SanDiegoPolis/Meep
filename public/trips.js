import { cityPicker, labeled, monthDayField, monthDayInput, monthDayPicker } from "./forms.js";
import { $, api, button, cityLabel, dateRange, el, heading, notify } from "./ui.js";

const templates = [
  ["brief", "简洁通知", (date, city) => `${date} 我会在${city}，想见面的朋友可以私聊我。`],
  ["meet", "轻松约见", (date, city) => `群友们，${date}我在${city}！有同城的朋友想约饭或碰个面吗？`],
  ["formal", "正式行程", (date, city) => `和大家同步一下行程：${date}我将在${city}。如有见面安排，欢迎提前联系。`],
  ["playful", "俏皮打卡", (date, city) => `📍 行程刷新！${date}出没于${city}。同城的小伙伴，要不要来个线下碰头？`],
];

export function renderTrips(main, initial, day, onSessionExpired) {
  let state = initial;
  let activeIndex;
  let deletionIndex;
  let city;
  let busy = false;

  const layout = el("div", "trip-layout");
  const form = el("form", "panel trip-form");
  const title = el("h2");
  const formHeading = el("div", "panel-heading");
  const newPlan = button("新建计划", "button secondary small");
  formHeading.append(title, newPlan);

  const fields = el("fieldset", "trip-fields");
  const citySlot = el("div");
  const repeat = el("input");
  repeat.type = "checkbox";
  const repeatControl = el("label", "trip-repeat");
  repeatControl.append(repeat, "每年重复");
  const dateGrid = el("div", "form-grid");
  const start = dateInput();
  const end = dateInput();
  dateGrid.append(labeled("开始日期", start), labeled("结束日期", end));
  const calendar = monthDayPicker(day);
  const annualGrid = el("div", "form-grid");
  const annualStart = monthDayInput();
  const annualEnd = monthDayInput();
  annualGrid.append(monthDayField("开始日期", annualStart, calendar.open), monthDayField("结束日期", annualEnd, calendar.open));
  fields.append(citySlot, repeatControl, dateGrid, annualGrid);
  const submit = button("保存计划", "button primary");
  submit.type = "submit";
  const saveError = el("p", "error trip-feedback");
  saveError.setAttribute("role", "alert");
  const formActions = el("div", "form-actions");
  formActions.append(submit);
  form.append(formHeading, fields, formActions, saveError);

  const saved = el("section", "panel trip-saved");
  const list = el("ul", "trip-list");
  saved.append(el("h2", "", "已保存的计划"), list);

  const share = el("section", "panel trip-share");
  const template = el("select");
  for (const [key, label] of templates) {
    const option = el("option", "", label);
    option.value = key;
    template.append(option);
  }
  const preview = el("textarea");
  preview.readOnly = true;
  preview.rows = 4;
  preview.placeholder = "选择外出城市和起止日期后生成。";
  const copy = button("复制文案", "button secondary small");
  const copyHelp = el("p", "hint trip-feedback");
  share.append(el("h2", "", "文案"), labeled("文案风格", template), labeled("预览", preview), copy, copyHelp);
  layout.append(form, share, saved);

  const deleteDialog = el("dialog", "location-dialog trip-delete-dialog");
  const deleteTitle = el("h2", "", "删除外出计划？");
  deleteTitle.id = "trip-delete-title";
  const deleteDetails = el("p");
  deleteDetails.id = "trip-delete-details";
  deleteDialog.setAttribute("aria-labelledby", deleteTitle.id);
  deleteDialog.setAttribute("aria-describedby", deleteDetails.id);
  const cancelDelete = button("取消", "button secondary");
  cancelDelete.autofocus = true;
  cancelDelete.addEventListener("click", () => deleteDialog.close());
  const confirmDelete = button("删除计划", "button trip-delete-confirm");
  confirmDelete.addEventListener("click", () => {
    deleteDialog.close();
    void removePlan(deletionIndex);
  });
  const deleteActions = el("div", "dialog-actions");
  deleteActions.append(cancelDelete, confirmDelete);
  deleteDialog.append(deleteTitle, deleteDetails, deleteActions);
  main.replaceChildren(heading("外出计划"), layout, deleteDialog, calendar.dialog);

  newPlan.addEventListener("click", () => selectPlan(undefined, true));
  for (const input of [start, end, annualStart, annualEnd]) input.addEventListener("input", updatePreview);
  repeat.addEventListener("change", () => {
    updateDateMode();
    updatePreview();
  });
  template.addEventListener("change", updatePreview);
  copy.addEventListener("click", async () => {
    if (await writeClipboard(preview.value)) notify("已复制文案");
    else showCopyHelp();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    saveError.textContent = "";
    let plan;
    try {
      const id = city.value();
      if (!id) throw new Error("请从搜索结果中选择外出城市。");
      const dates = selectedDates();
      if (!dates.annual && dates.start > dates.end) throw new Error("结束日期不能早于开始日期。");
      plan = { city: id, ...dates };
    } catch (error) {
      saveError.textContent = error.message;
      return;
    }

    const index = activeIndex ?? state.trips.length;
    setBusy(true);
    try {
      state = await api("/api/trips", "POST", { revision: state.revision, index: activeIndex, plan });
      if (!form.isConnected) return;
      selectPlan(index);
      notify("计划已保存");
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  });

  selectPlan();

  function selectPlan(index, focus = false) {
    activeIndex = index;
    const trip = state.trips[index];
    title.textContent = trip ? "编辑外出计划" : "新建外出计划";
    newPlan.hidden = !trip;
    city = cityPicker("外出城市", trip?.city, { onChange: updatePreview });
    citySlot.replaceChildren(city.node);
    repeat.checked = trip?.annual === true;
    start.value = !trip?.annual && trip ? trip.start : day;
    end.value = !trip?.annual && trip ? trip.end : day;
    annualStart.value = trip?.annual ? trip.start : start.value.slice(5);
    annualEnd.value = trip?.annual ? trip.end : end.value.slice(5);
    updateDateMode();
    saveError.textContent = "";
    if (!trip && !state.canAdd) saveError.textContent = "地点时段已满。删除一条旧计划后可以继续添加。";
    renderList();
    updatePreview();
    if (focus) ($("input", city.node) ?? (repeat.checked ? annualStart : start)).focus();
  }

  function renderList() {
    list.replaceChildren(...state.trips.map((trip, index) => {
      const row = el("li", index === activeIndex ? "selected" : "");
      const info = el("div", "trip-summary");
      info.append(el("strong", "", cityLabel(trip.city) || "待更新的城市"),
        el("span", "hint", dateRange(trip.start, trip.end, trip.annual)));
      const actions = el("div", "trip-row-actions");
      const edit = button("编辑", "button secondary small");
      const remove = button("删除", "button quiet small");
      edit.addEventListener("click", () => selectPlan(index, true));
      remove.addEventListener("click", () => {
        if (busy) return;
        deletionIndex = index;
        deleteDetails.textContent = (cityLabel(trip.city) || "待更新的城市") + " · " + dateRange(trip.start, trip.end, trip.annual);
        deleteDialog.showModal();
      });
      actions.append(edit, remove);
      row.append(info, actions);
      return row;
    }));
    if (!state.trips.length) list.append(el("li", "hint", "还没有外出计划。"));
  }

  async function removePlan(index) {
    if (busy) return;
    setBusy(true);
    saveError.textContent = "";
    try {
      state = await api("/api/trips", "DELETE", { revision: state.revision, index });
      if (!form.isConnected) return;
      if (index === activeIndex) selectPlan();
      else {
        if (activeIndex !== undefined && index < activeIndex) activeIndex--;
        renderList();
      }
      notify("已删除外出计划");
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  }

  function updatePreview() {
    const place = city.choice();
    const [,, format] = templates.find(([key]) => key === template.value);
    const { start, end, annual } = selectedDates();
    const ready = annual ? [start, end].every((date) => /^[0-9]{2}-[0-9]{2}$/.test(date)) : start && end && start <= end;
    preview.value = place && ready ? format(dateRange(start, end, annual), place.name) : "";
    copyHelp.textContent = "";
    updateControls();
  }

  function selectedDates() {
    return repeat.checked
      ? { start: annualStart.value, end: annualEnd.value, annual: true }
      : { start: start.value, end: end.value, annual: false };
  }

  function updateDateMode() {
    dateGrid.hidden = start.disabled = end.disabled = repeat.checked;
    annualGrid.hidden = annualStart.disabled = annualEnd.disabled = !repeat.checked;
  }

  function setBusy(value) {
    busy = value;
    updateControls();
  }

  function updateControls() {
    fields.disabled = template.disabled = list.inert = busy;
    submit.disabled = busy || (activeIndex === undefined && !state.canAdd);
    newPlan.disabled = busy || !state.canAdd;
    copy.disabled = busy || !preview.value;
  }

  function handleError(error) {
    if (!form.isConnected) return;
    if (error.status === 401) void onSessionExpired();
    else saveError.textContent = error.message;
  }

  function showCopyHelp() {
    copyHelp.textContent = "复制失败，可手动复制已选中的文案。";
    preview.focus({ preventScroll: true });
    preview.select();
  }
}

function dateInput() {
  const input = el("input");
  input.type = "date";
  input.required = true;
  return input;
}

async function writeClipboard(text) {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
