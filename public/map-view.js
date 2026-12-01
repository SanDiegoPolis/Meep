import { $, el, iconButton } from "./ui.js";

const center = { x: .5, y: .5 };
const fullFit = { x: 1, y: 1 };
const world = { ...center, zoom: 1 };
const latitudeSpan = 360 * 420 / 1000;
const desktopZoom = { limit: 48, step: 1.5, countryScale: 1 };
const phoneZoom = { limit: 144, step: 1.6, countryScale: 1.15 };
const mapAspect = 1000 / 420;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const wrap = (value) => ((value % 1) + 1) % 1;
const longitudeX = (longitude) => (longitude + 180) / 360;
const latitudeY = (latitude) => (84 - latitude) / latitudeSpan;

export function mapFit(width, height) {
  if (!width || !height) return fullFit;
  const aspect = width / height;
  return { x: Math.min(1, mapAspect / aspect), y: Math.min(1, aspect / mapAspect) };
}

export function countryCamera(country, fit = fullFit, countryScale = 1) {
  if (!country) return world;
  const { west, east, south, north } = country;
  const width = (east - west) / 360;
  const height = (north - south) / latitudeSpan;
  const zoom = clamp(countryScale / (1.24 * Math.max(width * fit.x, height * fit.y)), 1, 16 * countryScale);
  return cameraAt(longitudeX((west + east) / 2), latitudeY((south + north) / 2), zoom, fit);
}

export function moveCamera(camera, zoom, from = center, to = from, fit = fullFit, limit = desktopZoom.limit) {
  const nextZoom = clamp(zoom, 1, limit);
  return cameraAt(
    camera.x + ((from.x - .5) / camera.zoom - (to.x - .5) / nextZoom) / fit.x,
    camera.y + ((from.y - .5) / camera.zoom - (to.y - .5) / nextZoom) / fit.y,
    nextZoom,
    fit,
  );
}

export function screenPoint(camera, { lat, lon }, fit = fullFit) {
  const x = longitudeX(lon);
  const offset = camera.zoom * fit.x <= 1 ? x - .5 : wrap(x - camera.x + .5) - .5;
  return { x: .5 + offset * camera.zoom * fit.x, y: .5 + (latitudeY(lat) - camera.y) * camera.zoom * fit.y };
}

function cameraAt(x, y, zoom, fit) {
  if (zoom === 1) return world;
  const halfHeight = Math.min(.5, .5 / (zoom * fit.y));
  return { x: zoom * fit.x <= 1 ? .5 : wrap(x), y: clamp(y, halfHeight, 1 - halfHeight), zoom };
}

export function mountMapView(stage, toolbarHost, country, onChange, signal) {
  const surface = $(".map-surface", stage);
  const caption = $(".map-view-label", stage);
  const actions = el("div", "map-actions");
  actions.setAttribute("role", "group");
  actions.setAttribute("aria-label", "地图控制");
  const zoomIn = iconButton("放大地图", "plus");
  const zoomOut = iconButton("缩小地图", "minus");
  const showWorld = iconButton("切回世界视图", "globe");
  actions.append(zoomIn, zoomOut, showWorld);
  const phone = window.matchMedia("(pointer: coarse) and (max-width: 720px), (pointer: coarse) and (max-width: 1000px) and (max-height: 600px)");
  let zoomSettings = phone.matches ? phoneZoom : desktopZoom;
  let fit = mapFit(stage.clientWidth, stage.clientHeight);
  let camera = countryCamera(country, fit, zoomSettings.countryScale);
  let label = country?.name ?? "";
  let framedCountry = country;
  let returnCountry;
  const showCountry = iconButton("返回所在国视图", "pin");
  setReturnCountry(country);
  showCountry.addEventListener("click", () => {
    if (returnCountry) show(countryCamera(returnCountry, fit, zoomSettings.countryScale), returnCountry.name, returnCountry);
  }, { signal });
  actions.append(showCountry);
  let ownCity = null;
  const locateCity = iconButton("定位到我的城市", "locate");
  locateCity.classList.add("locate-city");
  locateCity.hidden = true;
  locateCity.addEventListener("click", () => {
    if (ownCity) show(cameraAt(longitudeX(ownCity.lon), latitudeY(ownCity.lat), zoomSettings.limit, fit), ownCity.name);
  }, { signal });
  actions.append(locateCity);
  toolbarHost.append(actions);

  const pointers = new Map();
  let gesture;
  let dragging = false;
  let suppressPinClick = false;
  let frame = null;
  const observer = new ResizeObserver(queueDraw);
  observer.observe(stage);
  phone.addEventListener("change", queueDraw, { signal });
  queueDraw();

  zoomIn.addEventListener("click", () => move(camera.zoom * zoomSettings.step), { signal });
  zoomOut.addEventListener("click", () => move(camera.zoom / zoomSettings.step), { signal });
  showWorld.addEventListener("click", () => show(world), { signal });
  stage.addEventListener("wheel", (event) => {
    if (event.target.closest(".login-card")) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
    const factor = Math.exp(-clamp(event.deltaY * unit, -300, 300) * .0025);
    const zoom = clamp(camera.zoom * factor, 1, zoomSettings.limit);
    if (zoom === camera.zoom && !event.ctrlKey) return;
    event.preventDefault();
    move(zoom, relativePoint(event.clientX, event.clientY));
  }, { passive: false, signal });
  stage.addEventListener("keydown", (event) => {
    if (event.target !== stage || event.ctrlKey || event.altKey || event.metaKey) return;
    const directions = {
      ArrowLeft: { x: .35, y: .5 }, ArrowRight: { x: .65, y: .5 },
      ArrowUp: { x: .5, y: .35 }, ArrowDown: { x: .5, y: .65 },
    };
    if (event.key === "+" || event.key === "=") move(camera.zoom * zoomSettings.step);
    else if (event.key === "-") move(camera.zoom / zoomSettings.step);
    else if (camera.zoom > 1 && directions[event.key]) {
      move(camera.zoom, directions[event.key], center);
    } else return;
    event.preventDefault();
  }, { signal });
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointers.size >= 2 || event.target.closest(".map-actions, .login-card")) return;
    if (!pointers.size) suppressPinClick = false;
    if (event.pointerType === "mouse" && event.target.closest(".map-pin")) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    gesture = sampleGesture();
    if (pointers.size === 2) startDrag();
    else if (!event.target.closest(".map-pin")) stage.setPointerCapture(event.pointerId);
  }, { signal });
  stage.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const next = sampleGesture();
    if (!dragging && Math.hypot(next.x - gesture.x, next.y - gesture.y) < 4) return;
    if (!dragging) startDrag();
    const factor = gesture.distance > 0 && next.distance > 0 ? next.distance / gesture.distance : 1;
    move(camera.zoom * factor, relativePoint(gesture.x, gesture.y), relativePoint(next.x, next.y));
    gesture = next;
  }, { signal });
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
    stage.addEventListener(eventName, (event) => {
      if (event.type === "lostpointercapture" && event.target !== stage) return;
      if (!pointers.delete(event.pointerId)) return;
      if (pointers.size) gesture = sampleGesture();
      else {
        dragging = false;
        stage.classList.remove("dragging");
      }
    }, { signal });
  }
  stage.addEventListener("click", (event) => {
    if (suppressPinClick && event.detail && event.target.closest(".map-pin")) event.stopPropagation();
  }, { capture: true, signal });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (frame !== null) cancelAnimationFrame(frame);
  }, { once: true });

  return {
    point: (city) => screenPoint(camera, city, fit),
    setOwnCity(city, cityCountry) {
      ownCity = city;
      setReturnCountry(cityCountry ?? country);
      locateCity.hidden = false;
      locateCity.disabled = !city;
      locateCity.title = city ? "定位到我的城市 · " + city.name : "请先在个人资料中设置城市";
    },
  };

  function setReturnCountry(target) {
    returnCountry = target;
    showCountry.hidden = !target;
    if (target) showCountry.title = "返回所在国视图 · " + target.name;
  }

  function move(zoom, from, to) {
    show(moveCamera(camera, zoom, from, to, fit, zoomSettings.limit));
  }

  function relativePoint(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
  }

  function sampleGesture() {
    const [first, second] = pointers.values();
    if (!second) return { ...first, distance: 0 };
    return {
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
      distance: Math.hypot(second.x - first.x, second.y - first.y),
    };
  }

  function startDrag() {
    dragging = true;
    suppressPinClick = true;
    stage.classList.add("dragging");
    for (const id of pointers.keys()) stage.setPointerCapture(id);
  }

  function show(next, nextLabel = "", countryToFit = null) {
    framedCountry = countryToFit;
    if (camera.x === next.x && camera.y === next.y && camera.zoom === next.zoom && label === nextLabel) return;
    camera = next;
    label = nextLabel;
    queueDraw();
  }

  function queueDraw() {
    if (frame !== null || signal.aborted) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const { clientWidth: width, clientHeight: height } = stage;
      const nextFit = mapFit(width, height);
      const nextSettings = phone.matches ? phoneZoom : desktopZoom;
      if (nextFit.x !== fit.x || nextFit.y !== fit.y || nextSettings !== zoomSettings) {
        fit = nextFit;
        zoomSettings = nextSettings;
        camera = framedCountry ? countryCamera(framedCountry, fit, zoomSettings.countryScale)
          : cameraAt(camera.x, camera.y, Math.min(camera.zoom, zoomSettings.limit), fit);
      }
      const { x, y, zoom } = camera;
      const tileWidth = width * zoom * fit.x;
      const tileHeight = height * zoom * fit.y;
      surface.style.backgroundSize = tileWidth + "px " + tileHeight + "px";
      surface.style.backgroundPosition = (width / 2 - x * tileWidth) + "px " + (height / 2 - y * tileHeight) + "px";
      surface.style.backgroundRepeat = zoom * fit.x > 1 ? "repeat-x" : "no-repeat";
      caption.textContent = zoom === 1 ? "世界视图"
        : [label, zoom.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) + "×"].filter(Boolean).join(" · ");
      stage.classList.toggle("zoomed", zoom > 1);
      zoomOut.disabled = zoom === 1;
      zoomIn.disabled = zoom >= zoomSettings.limit;
      onChange();
    });
  }
}
