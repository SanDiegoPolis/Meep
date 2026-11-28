import { button, el } from "./ui.js";

const focusable = "a[href], button:not(:disabled), input:not(:disabled):not([type='hidden']), textarea:not(:disabled), select:not(:disabled)";
const edge = 12;
const padding = 6;

export function startProfileTour(steps, { onSave, onFinish }) {
  const visibleSteps = steps.filter(([node]) => node);
  const layer = el("div", "profile-tour");
  const highlight = el("div", "profile-tour-highlight");
  highlight.setAttribute("aria-hidden", "true");
  const card = el("section", "profile-tour-card");
  card.setAttribute("aria-labelledby", "profile-tour-title");
  const progress = el("div", "profile-tour-progress");
  progress.id = "profile-tour-progress";
  const title = el("h2");
  title.id = "profile-tour-title";
  title.tabIndex = -1;
  title.setAttribute("aria-describedby", "profile-tour-progress profile-tour-description");
  const description = el("p", "hint");
  description.id = "profile-tour-description";
  const skip = button("跳过", "button quiet small");
  const next = button("下一步", "button primary small");
  const actions = el("div", "profile-tour-actions");
  actions.append(skip, next);
  card.append(progress, title, description, actions);
  layer.append(highlight, card);
  document.body.append(layer);

  const events = new AbortController();
  const { signal } = events;
  const resize = new ResizeObserver(queuePosition);
  const changes = new MutationObserver(queuePosition);
  const blocked = [];
  let index = 0;
  let target;
  let frame = 0;

  skip.addEventListener("click", finish);
  next.addEventListener("click", () => {
    if (atLastStep()) onSave();
    else showStep(index + 1);
  });
  window.addEventListener("scroll", queuePosition, { capture: true, passive: true, signal });
  window.addEventListener("resize", queuePosition, { signal });
  window.visualViewport?.addEventListener("resize", queuePosition, { signal });
  window.visualViewport?.addEventListener("scroll", queuePosition, { signal });
  document.addEventListener("keydown", handleKeys, { signal });
  showStep(0);

  return { atLastStep, dispose, finish, setBusy };

  function showStep(step) {
    unblock();
    index = step;
    const [node, label, help] = visibleSteps[index];
    target = node;
    progress.textContent = "第 " + (index + 1) + " / " + visibleSteps.length + " 步";
    title.textContent = label;
    description.textContent = help;
    next.textContent = atLastStep() ? "保存并完成" : "下一步";

    for (let branch = target; branch !== document.body; branch = branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling !== branch && sibling !== layer && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          blocked.push(sibling);
        }
      }
    }
    resize.disconnect();
    changes.disconnect();
    resize.observe(target);
    resize.observe(card);
    changes.observe(target, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    target.scrollIntoView({ block: "center", behavior: "instant" });
    title.focus({ preventScroll: true });
    position();
  }

  function atLastStep() {
    return index === visibleSteps.length - 1;
  }

  function setBusy(busy) {
    skip.disabled = next.disabled = busy;
  }

  function handleKeys(event) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && !skip.disabled) {
      event.preventDefault();
      finish();
    }
    if (event.key !== "Tab") return;
    const fields = target.matches(focusable) ? [target] : [...target.querySelectorAll(focusable)];
    const stops = [...fields, skip, next].filter((node) => !node.disabled && node.getClientRects().length);
    if (!stops.length) return;
    const active = stops.indexOf(document.activeElement);
    const direction = event.shiftKey ? -1 : 1;
    const destination = active < 0 ? (event.shiftKey ? stops.at(-1) : stops[0])
      : stops[(active + direction + stops.length) % stops.length];
    event.preventDefault();
    destination.focus();
  }

  function queuePosition() {
    if (!frame) frame = requestAnimationFrame(position);
  }

  function position() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const viewport = window.visualViewport;
    const viewLeft = viewport?.offsetLeft ?? 0;
    const viewTop = viewport?.offsetTop ?? 0;
    const viewWidth = viewport?.width ?? document.documentElement.clientWidth;
    const viewHeight = viewport?.height ?? window.innerHeight;
    const viewRight = viewLeft + viewWidth;
    const viewBottom = viewTop + viewHeight;
    const bounds = target.getBoundingClientRect();
    const options = target.querySelector(".city-options:not([hidden])")?.getBoundingClientRect();
    const left = bounds.left - padding;
    const top = bounds.top - padding;
    const right = bounds.right + padding;
    const bottom = Math.max(bounds.bottom, options?.bottom ?? bounds.bottom) + padding;
    setBox(highlight, left, top);
    highlight.style.width = right - left + "px";
    highlight.style.height = bottom - top + "px";

    card.style.maxWidth = viewWidth - 2 * edge + "px";
    card.style.maxHeight = viewHeight - 2 * edge + "px";
    const { width, height } = card.getBoundingClientRect();
    const minX = viewLeft + edge;
    const maxX = viewRight - width - edge;
    const minY = viewTop + edge;
    const maxY = viewBottom - height - edge;
    let x = clamp(left, minX, maxX);
    let y = clamp(bottom + edge, minY, maxY);
    if (right + edge <= maxX) {
      x = right + edge;
      y = clamp(top, minY, maxY);
    } else if (left - width - edge >= minX) {
      x = left - width - edge;
      y = clamp(top, minY, maxY);
    } else if (bottom + edge > maxY && top - height - edge >= minY) {
      y = top - height - edge;
    }
    setBox(card, x, y);
  }

  function unblock() {
    for (const node of blocked.splice(0)) node.inert = false;
  }

  function dispose() {
    events.abort();
    resize.disconnect();
    changes.disconnect();
    if (frame) cancelAnimationFrame(frame);
    unblock();
    layer.remove();
  }

  function finish() {
    dispose();
    if (!target.hasAttribute("tabindex") && !target.matches(focusable)) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.removeAttribute("tabindex");
    } else {
      target.focus({ preventScroll: true });
    }
    onFinish();
  }
}

function setBox(node, left, top) {
  node.style.left = left + "px";
  node.style.top = top + "px";
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, max));
}
