import { $, api, avatar, cityLabel, dateRange, el, heading, icon, iconButton, statusPill } from "./ui.js";
import { mountMapView } from "./map-view.js";
import { mountLogin } from "./login.js";

const collator = new Intl.Collator("zh-CN");
const nickname = (member) => member.nickname || "社区成员";
const compareByNickname = (a, b) => collator.compare(nickname(a), nickname(b));
const nextVisitDate = (member) => member.visit.periods?.[0]?.start ?? "9999-12-31";

export function mountMap(main, session, onDemoLogin, onSessionExpired, onLogin) {
  const title = heading("世界地图", "网站会保留最近一次识别到的登录城市。");
  title.classList.add("map-hero");
  main.replaceChildren(title);

  const layout = el("div", "map-layout");
  layout.innerHTML = `
    <section class="map-card" aria-label="世界地图">
      <div class="map-stage" role="group" tabindex="0" aria-label="地图视角，用方向键平移，用加减键缩放">
        <div class="map-surface" role="img" aria-label="世界地图底图"></div>
        <div class="map-chrome">${icon("globe")}<span class="map-view-label"></span></div>
        <div class="map-pins" aria-label="成员地图标记"></div>
        <div class="map-mask empty" hidden><p class="map-empty"></p></div>
      </div>
      <div class="map-footer">
        <span>${icon("pin")} 城市级定位</span>
        <span class="map-count"></span>
      </div>
    </section>
    <aside class="map-sidebar" data-list="nearby">
      ${session.viewer ? `
        <div class="map-list-switch" role="group" aria-label="地图成员列表">
          <button type="button" data-list="nearby" aria-controls="map-nearby" aria-pressed="true">同城与来访</button>
          <button type="button" data-list="roster" aria-controls="map-roster" aria-pressed="false">地图成员</button>
        </div>
        <section id="map-nearby" class="panel city-overview" aria-label="同城与来访" hidden></section>` : ""}
      <section id="map-roster" class="panel ${session.viewer ? "roster" : ""} map-roster" aria-label="地图成员"></section>
    </aside>`;
  main.append(layout);

  const stage = $(".map-stage", layout);
  const pins = $(".map-pins", layout);
  const empty = $(".map-mask", layout);
  const count = $(".map-count", layout);
  const roster = $(".map-roster", layout);
  const overview = $(".city-overview", layout);
  const controls = new AbortController();
  const { signal } = controls;
  const popover = createPopover(session.fields, signal);
  let members = [];
  let signature = null;
  let query = "";
  let loading = Boolean(session.viewer);
  let message = "";
  let fetching = false;
  let queued = false;
  let loginLayer;
  const view = mountMapView(stage, $(".map-footer", layout), session.mapCountry, renderPins, signal);

  if (session.viewer) {
    view.setOwnCity(null);
    const sidebar = $(".map-sidebar", layout);
    const tabs = sidebar.querySelectorAll(".map-list-switch button");
    for (const tab of tabs) tab.addEventListener("click", () => {
      sidebar.dataset.list = tab.dataset.list;
      for (const option of tabs) option.setAttribute("aria-pressed", String(option === tab));
      popover.close();
    }, { signal });
    roster.innerHTML = `
      <div class="panel-heading"><h2>地图成员</h2><span class="badge" id="roster-count">—</span></div>
      <label class="searchbox">${icon("search")}<input type="search" maxlength="80" placeholder="搜索昵称或城市" aria-label="搜索地图成员"></label>
      <div class="roster-list"></div>`;
    $("input", roster).addEventListener("input", (event) => {
      query = event.target.value.trim().toLocaleLowerCase();
      redraw();
    });
    redraw();
    void refresh();
  } else {
    roster.innerHTML = `
      <div class="panel-heading"><h2>如何使用地图</h2></div>
      <ul class="guide-list">
        <li>${icon("pin")}<div><strong>城市级位置</strong>地图上的位置以城市为单位。</div></li>
        <li>${icon("calendar")}<div><strong>设置地点时段</strong>为老家和常驻地安排时段，也可以添加外出计划。</div></li>
        <li>${icon("shield")}<div><strong>控制地图可见性</strong>设置可约状态，或选择隐身。</div></li>
      </ul>`;
    loginLayer = el("div", "login-layer");
    loginLayer.innerHTML = `
      <section class="login-card" id="login" aria-labelledby="login-title">
        <h2 id="login-title">登录查看地图成员</h2>
        ${session.demo ? "<p>使用本机演示账号体验成员地图。</p>" : ""}
        <div class="login-actions"></div>
      </section>`;
    loginLayer.addEventListener("wheel", (event) => {
      if (!event.ctrlKey) event.preventDefault();
    }, { passive: false, signal });
    document.body.append(loginLayer);
    const actions = $(".login-actions", loginLayer);
    if (session.demo) {
      for (const [account, label, type] of [
        ["member", "体验成员", "primary"], ["admin", "体验管理员", "secondary"],
      ]) {
        const control = el("button", "button " + type, label);
        control.type = "button";
        control.addEventListener("click", () => onDemoLogin(account, actions));
        actions.append(control);
      }
    } else {
      actions.classList.add("login-methods");
      mountLogin(actions, session, onLogin);
    }
    positionLoginLayer(loginLayer, stage, signal);
    count.textContent = "登录后显示成员";
  }

  return { refresh, dispose };

  function visibleMembers() {
    if (!query) return members;
    return members.filter((member) => [member.nickname, cityLabel(member.city)].some(
      (value) => value?.toLocaleLowerCase().includes(query),
    ));
  }

  function redraw() {
    popover.close();
    renderPins();
    const visible = visibleMembers();
    $("#roster-count", roster).textContent = visible.length + " 人";
    const list = $(".roster-list", roster);
    list.replaceChildren();
    if (!visible.length) {
      list.append(el("p", "roster-empty", message || (loading ? "正在加载成员…" : query ? "没有匹配的成员。" : "暂无公开位置的成员。")));
    }
    for (const member of visible) {
      const row = memberRow(member);
      popover.bind(row, [member], { preview: false });
      list.append(row);
    }
    const cities = new Set(members.map((member) => member.city.id)).size;
    count.textContent = loading ? "正在加载…" : members.length + " 位成员 · " + cities + " 座城市";
    empty.hidden = Boolean(visible.length);
    $(".map-empty", empty).textContent = message || (loading ? "正在加载地图…" : query ? "没有匹配的位置" : "还没有成员显示在地图上");
  }

  function renderPins() {
    if (!session.viewer) return;
    popover.close();
    const { clientWidth: width, clientHeight: height } = stage;
    const style = getComputedStyle(stage);
    const pinHeight = parseFloat(style.getPropertyValue("--map-pin-height"));
    const nameWidth = parseFloat(style.getPropertyValue("--map-pin-name-width"));
    const groups = cluster(visibleMembers(), view.point, width, height, pinHeight, nameWidth);
    const nodes = groups.map((group) => {
      const member = group.members[0];
      const pin = el("button", "map-pin" + (!member.nickname && group.members.length === 1 ? " only-avatar" : ""));
      const isHidden = group.members.length === 1 && member.status === "hidden";
      pin.classList.toggle("hidden-member-pin", isHidden);
      const halfWidth = pinWidth(group, nameWidth) / 2;
      if (group.x * width < halfWidth) pin.classList.add("edge-left");
      if ((1 - group.x) * width < halfWidth) pin.classList.add("edge-right");
      pin.type = "button";
      pin.style.left = group.x * 100 + "%";
      pin.style.top = "clamp(" + pinHeight / 2 + "px, " + group.y * 100 + "%, calc(100% - " + pinHeight / 2 + "px))";
      pin.append(avatar(member, "pin-avatar"));
      if (member.nickname) pin.append(el("span", "pin-name", member.nickname));
      if (group.members.length > 1) pin.append(el("span", "pin-count", "+" + (group.members.length - 1)));
      pin.setAttribute("aria-label", group.members.length > 1
        ? group.members.length + " 位相邻成员"
        : member.city.name + " · " + nickname(member) + (isHidden ? " · 隐身" : ""));
      popover.bind(pin, group.members);
      return pin;
    });
    pins.replaceChildren(...nodes);
  }

  function renderCityOverview(data) {
    overview.hidden = false;
    const header = el("div", "panel-heading");
    header.append(el("h2", "", "同城与来访"));
    overview.replaceChildren(header);
    if (!data) {
      const link = el("a", "button secondary small", "设置城市");
      link.href = "#profile";
      overview.append(el("p", "hint", "设置老家或常驻地后，即可查看同城和来访成员。"), link);
      return;
    }
    const city = el("span", "badge", data.city.name);
    city.title = cityLabel(data.city);
    header.append(city);
    const membersById = new Map(members.map((member) => [member.id, member]));
    const sameCity = data.sameCityIds.map((id) => membersById.get(id)).filter(Boolean).sort(compareByNickname);
    const visitors = data.visitors.map((member) => ({
      ...(membersById.get(member.id) ?? member),
      visit: { city: data.city, periods: member.visitPeriods },
    })).sort((a, b) => nextVisitDate(a).localeCompare(nextVisitDate(b)) || compareByNickname(a, b));
    for (const [title, people, emptyMessage] of [
      ["同城成员", sameCity, "暂无同城成员。"],
      ["计划来访", visitors, "暂无计划来访的成员。"],
    ]) {
      const group = el("section", "city-overview-group");
      const heading = el("div", "panel-heading city-overview-heading");
      heading.append(el("h3", "", title), el("span", "badge", people.length + " 人"));
      group.append(heading);
      if (people.length) {
        const list = el("div", "roster-list city-overview-list");
        for (const person of people) {
          const row = memberRow(person, statusPill(person.status));
          popover.bind(row, [person], { preview: false });
          list.append(row);
        }
        group.append(list);
      } else {
        group.append(el("p", "hint", emptyMessage));
      }
      overview.append(group);
    }
  }

  async function refresh() {
    if (!session.viewer || signal.aborted) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    try {
      const data = await api("/api/map", "GET", undefined, signal);
      if (signal.aborted) return;
      const next = JSON.stringify([data.members, data.cityOverview]);
      if (signature === next && !message) return;
      signature = next;
      members = data.members.sort((a, b) => collator.compare(a.city.name, b.city.name) || compareByNickname(a, b));
      loading = false;
      message = "";
      view.setOwnCity(data.cityOverview?.city ?? null, data.cityOverview?.countryView);
      redraw();
      renderCityOverview(data.cityOverview);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) {
        onSessionExpired();
        return;
      }
      // Avoid leaving previously visible profiles on screen when refresh fails.
      members = [];
      signature = null;
      loading = false;
      message = "地图加载失败，稍后自动重试。";
      view.setOwnCity(null);
      overview.replaceChildren();
      overview.hidden = true;
      redraw();
    } finally {
      fetching = false;
      if (queued) {
        queued = false;
        void refresh();
      }
    }
  }

  function dispose() {
    controls.abort();
    popover.close();
    loginLayer?.remove();
  }
}

function positionLoginLayer(layer, stage, signal) {
  const card = $(".login-card", layer);

  function position() {
    const map = stage.getBoundingClientRect();
    const viewport = layer.getBoundingClientRect();
    const horizontal = clampOffset(map.left + window.scrollX + map.width / 2, viewport.width, card.offsetWidth, 12);
    // The former overlay had 38px above the card and 12px below it.
    const vertical = clampOffset(map.top + window.scrollY + map.height / 2 + 13, viewport.height, card.offsetHeight, 8);
    card.style.transform = "translate(" + horizontal + "px, " + vertical + "px)";
  }

  function clampOffset(anchor, viewportSize, cardSize, padding) {
    const limit = Math.max(0, (viewportSize - cardSize) / 2 - padding);
    return Math.max(-limit, Math.min(limit, anchor - viewportSize / 2));
  }

  position();
  const resize = new ResizeObserver(position);
  resize.observe(card);
  window.addEventListener("resize", position, { signal });
  signal.addEventListener("abort", () => resize.disconnect(), { once: true });
}

function cluster(members, point, width, height, pinHeight, nameWidth) {
  const cities = new Map();
  for (const member of members) {
    const { id } = member.city;
    if (!cities.has(id)) {
      const position = point(member.city);
      if (position.x < 0 || position.x > 1 || position.y < 0 || position.y > 1) continue;
      cities.set(id, { ...position, members: [] });
    }
    cities.get(id).members.push(member);
  }
  const groups = [];
  for (const city of [...cities.values()].sort((a, b) => b.members.length - a.members.length)) {
    const near = groups.find((group) => Math.abs(group.x - city.x) * width < (pinWidth(group, nameWidth) + pinWidth(city, nameWidth)) / 2 + 5
      && Math.abs(group.y - city.y) * height < pinHeight + 2);
    if (near) near.members.push(...city.members);
    else groups.push(city);
  }
  return groups;
}

function pinWidth(group, maxNameWidth) {
  const nameLength = Array.from(group.members[0].nickname || "").length;
  const nameWidth = nameLength ? Math.min(maxNameWidth, nameLength * 12) + 9 : 0;
  return 33 + nameWidth + (group.members.length > 1 ? 24 : 0);
}

function memberRow(member, detail = el("span", "row-city", member.city.name)) {
  const row = el("button", "roster-row");
  row.type = "button";
  row.append(avatar(member, "tiny-avatar"), el("span", "row-name", nickname(member)), detail);
  if (member.status === "hidden") row.append(el("span", "hidden-member-label", "隐身"));
  row.insertAdjacentHTML("beforeend", icon("chevron"));
  return row;
}

function createPopover(fields, signal) {
  const card = $("#member-card");
  const content = el("div", "member-card-content");
  card.replaceChildren(content);
  let open = null;
  let timer;
  let returningFocus = false;

  function close(restoreFocus = false) {
    clearTimeout(timer);
    if (!open) return;
    const anchor = open.anchor;
    anchor.setAttribute("aria-expanded", "false");
    open = null;
    card.hidden = true;
    content.replaceChildren();
    if (restoreFocus && anchor.isConnected) {
      returningFocus = true;
      anchor.focus({ preventScroll: true });
      returningFocus = false;
    }
  }

  function scheduleClose() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!open?.pinned && !card.matches(":hover") && !card.contains(document.activeElement)
          && open?.anchor !== document.activeElement) close();
    }, 180);
  }

  function show(anchor, members, pinned) {
    clearTimeout(timer);
    if (!pinned && open?.pinned) return;
    if (open?.anchor !== anchor) close();
    open = { anchor, members, pinned };
    anchor.setAttribute("aria-expanded", "true");
    card.hidden = false;
    render(members.length === 1 ? members[0] : null);
    if (pinned) $("button", card)?.focus({ preventScroll: true });
  }

  function render(member) {
    content.replaceChildren();
    card.classList.toggle("nearby-card", !member);
    const top = el("div", "member-heading");
    if (member) {
      const identity = el("div");
      identity.append(el("h3", "", nickname(member)));
      if (member.city) identity.append(el("p", "", cityLabel(member.city)));
      top.append(avatar(member), identity);
    } else {
      top.append(el("h3", "", "附近的 " + open.members.length + " 位成员"));
    }
    const dismiss = iconButton("关闭成员资料", "close");
    dismiss.addEventListener("click", () => close(true));
    top.append(dismiss);
    if (member && open.members.length > 1) {
      const back = el("button", "button quiet small popover-back", "返回成员列表");
      back.type = "button";
      back.insertAdjacentHTML("afterbegin", icon("arrow"));
      back.addEventListener("click", () => {
        render(null);
        $("button", content)?.focus({ preventScroll: true });
      });
      content.append(back);
    }
    content.append(top);
    if (member) {
      if (member.status) content.append(statusPill(member.status));
      if (member.visit?.periods?.length) {
        const visit = el("section", "member-visit");
        const periods = el("ul");
        for (const { start, end } of member.visit.periods) {
          periods.append(el("li", "", dateRange(start, end)));
        }
        visit.append(el("h4", "", member.visit.city.name + "来访时段"), periods);
        content.append(visit);
      }
      const details = el("dl", "member-details");
      const values = [["老家", cityLabel(member.home)], ["常驻地", cityLabel(member.residence)],
        ...fields.filter(({ key }) => key !== "nickname").map(({ label, key }) => [label, member[key]])];
      for (const [label, value] of values) {
        if (!value) continue;
        const row = el("div");
        row.append(el("dt", "", label), el("dd", "", value));
        details.append(row);
      }
      if (details.childElementCount) content.append(details);
    } else {
      for (const item of open.members) {
        const row = memberRow(item);
        row.addEventListener("click", () => {
          render(item);
          $("button", content)?.focus({ preventScroll: true });
        });
        content.append(row);
      }
    }
    content.scrollTop = 0;
    position();
  }

  function position() {
    if (!open) return;
    const anchor = open.anchor;
    const rect = anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportWidth = viewport?.width ?? document.documentElement.clientWidth;
    const viewportBottom = viewportTop + (viewport?.height ?? document.documentElement.clientHeight);
    const clip = anchor.closest(".roster-list, .map-stage")?.getBoundingClientRect();
    if (!anchor.isConnected || rect.bottom <= Math.max(viewportTop, clip?.top ?? viewportTop)
        || rect.top >= Math.min(viewportBottom, clip?.bottom ?? viewportBottom)) {
      close();
      return;
    }
    const gap = 8;
    const margin = 10;
    const maxHeight = 224;
    const above = rect.top - viewportTop - margin - gap;
    const below = viewportBottom - rect.bottom - margin - gap;
    card.style.maxWidth = viewportWidth - 2 * margin + "px";
    const desired = Math.min(maxHeight, content.scrollHeight + 2);
    const opensAbove = above >= desired || above >= below;
    const room = opensAbove ? above : below;
    if (room < 26) {
      close();
      return;
    }
    card.dataset.side = opensAbove ? "above" : "below";
    card.style.setProperty("--card-height", Math.min(maxHeight, room) - 2 + "px");

    const face = $(".avatar", anchor)?.getBoundingClientRect() ?? rect;
    const center = face.left + face.width / 2;
    const width = card.offsetWidth;
    const left = Math.max(viewportLeft + margin, Math.min(viewportLeft + viewportWidth - width - margin, center - width / 2));
    const top = opensAbove ? rect.top - gap - card.offsetHeight : rect.bottom + gap;
    card.style.setProperty("--card-arrow", Math.max(10, Math.min(width - 10, center - left)) + "px");
    card.style.left = left + window.scrollX + "px";
    card.style.top = top + window.scrollY + "px";
  }

  function bind(anchor, members, { preview = members.length === 1 } = {}) {
    anchor.setAttribute("aria-controls", card.id);
    anchor.setAttribute("aria-expanded", "false");
    if (preview) {
      anchor.addEventListener("pointerenter", (event) => {
        if (event.pointerType === "mouse") show(anchor, members, false);
      });
      anchor.addEventListener("pointerleave", scheduleClose);
      anchor.addEventListener("focus", () => {
        if (!returningFocus && anchor.matches(":focus-visible")) show(anchor, members, false);
      });
      anchor.addEventListener("blur", scheduleClose);
    }
    anchor.addEventListener("click", () => {
      if (open?.anchor === anchor && open.pinned) close(true);
      else show(anchor, members, true);
    });
  }

  card.addEventListener("pointerenter", () => clearTimeout(timer), { signal });
  card.addEventListener("pointerleave", scheduleClose, { signal });
  card.addEventListener("focusout", scheduleClose, { signal });
  document.addEventListener("pointerdown", (event) => {
    if (open && !card.contains(event.target) && !open.anchor.contains(event.target)) close();
  }, { signal });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && open) close(true);
  }, { signal });
  window.addEventListener("scroll", (event) => {
    if (!(event.target instanceof Element && card.contains(event.target))) position();
  }, { signal, passive: true, capture: true });
  window.addEventListener("resize", position, { signal });
  window.visualViewport?.addEventListener("resize", position, { signal });
  window.visualViewport?.addEventListener("scroll", position, { signal });
  return { bind, close };
}
