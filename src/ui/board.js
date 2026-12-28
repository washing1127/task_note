const $ = (id) => document.getElementById(id),
  key = "task-note.v1",
  medium = 2,
  labels = { 1: "低", 2: "中", 3: "高" };
let data = [],
  trash = [],
  archived = false,
  timer,
  writable = true;
const native = window.webkit?.messageHandlers?.board;
let revision = -1,
  busy = false,
  reading = false;
function normalize(rows) {
  const ids = new Set();
  if (!Array.isArray(rows)) throw Error("文件不是项目清单");
  for (const p of rows) {
    if (!Array.isArray(p.tasks)) throw Error("项目缺少任务列表");
    for (const x of [p, ...p.tasks]) {
      if (!x.rank) x.rank = medium;
      if (
        typeof x.id !== "string" ||
        !/^[a-zA-Z0-9-]+$/.test(x.id) ||
        ids.has(x.id) ||
        typeof x.title !== "string" ||
        !x.title.trim() ||
        ![1, 2, 3].includes(x.rank) ||
        !Number.isFinite(x.created) ||
        (x.done != null && !Number.isFinite(x.done)) ||
        (x.dueAt != null && !validDue(x.dueAt)) ||
        typeof x.note !== "string"
      )
        throw Error("备份条目无效");
      ids.add(x.id);
      x.refs ??= x.url ? [{ name: x.url }] : [];
      x.progress ??= [];
      if (
        !Array.isArray(x.refs) ||
        !Array.isArray(x.progress) ||
        x.refs.some((r) => !r || typeof r !== "object") ||
        x.progress.some(
          (r) => !r || typeof r.text !== "string" || !Number.isFinite(r.at),
        )
      )
        throw Error("关联或进度格式无效");
    }
  }
  return rows;
}
if (!native)
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    data = normalize(Array.isArray(saved) ? saved : saved.data);
    trash = saved.trash || [];
  } catch {
    writable = false;
  }
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const date = (t) => new Date(t).toLocaleString("zh-CN", { hour12: false });
const make = (title, rank = medium, tasks) => ({
  id: crypto.randomUUID(),
  title,
  rank,
  created: Date.now(),
  done: null,
  note: "",
  refs: [],
  progress: [],
  tasks,
});
function notify(msg, undo) {
  clearTimeout(timer);
  const el = $("toast");
  el.hidden = false;
  el.textContent = msg;
  if (undo) {
    let b = document.createElement("button");
    b.className = "plain";
    b.textContent = "撤销";
    b.onclick = () => {
      el.hidden = true;
      undo();
    };
    el.append(b);
  }
  timer = setTimeout(() => (el.hidden = true), 7000);
}
async function refresh() {
  if (!native || busy || reading || $("editor").open) return;
  reading = true;
  const expected = revision;
  try {
    const result = await native.postMessage({ op: "read", revision });
    if (result.warning) $("warn").textContent = result.warning;
    else if ($("warn").textContent.startsWith("Markdown 同步失败"))
      $("warn").textContent = "";
    if (
      busy ||
      $("editor").open ||
      revision !== expected ||
      result.body === undefined
    )
      return;
    data = normalize(JSON.parse(result.body));
    trash = JSON.parse(result.trash);
    revision = result.revision;
    $("create").disabled = $("backup").disabled = $("restore").disabled = false;
    $("toast").hidden = true;
    $("warn").textContent = result.warning || "";
    render();
  } catch (e) {
    $("warn").textContent = "读取失败 " + e.message;
  } finally {
    reading = false;
    if (revision !== expected) purgeExpired();
  }
}
const sortPref = "task-note.sort-order";
const sortLabels = { rank: "优先级", created: "创建日期", finish: "完成日期" };
let sortKeys = Object.keys(sortLabels);
try {
  const saved = JSON.parse(localStorage.getItem(sortPref));
  if (Array.isArray(saved) && saved.length === sortKeys.length &&
      sortKeys.every(key => saved.includes(key))) sortKeys = saved;
} catch {}

const sortList = $("sortKeys");
const directions = { rank: "高 → 低", created: "早 → 晚", finish: "临近优先" };
function showSortKeys() {
  sortList.replaceChildren(...sortKeys.map((key, index) => {
    const row = document.createElement("button");
    row.dataset.key = key;
    row.setAttribute("aria-label", `${sortLabels[key]}，第 ${index + 1} 位，按上下键移动`);
    row.innerHTML = `<span class="grip" aria-hidden="true"></span>
      <span class="sort-number">${index + 1}</span>${sortLabels[key]}
      <small class="push">${directions[key]}</small>`;
    return row;
  }));
}
showSortKeys();

function moveSortKey(from, to) {
  if (from === to || to < 0 || to >= sortKeys.length) return;
  sortKeys.splice(to, 0, ...sortKeys.splice(from, 1));
  showSortKeys();
  sortList.children[to].focus({ preventScroll: true });
  try {
    localStorage.setItem(sortPref, JSON.stringify(sortKeys));
    $("sortError").textContent = "";
  } catch {
    $("sortError").textContent = "排序仅本次有效，无法保存到本机。";
  }
  previewTasks();
  render();
}

let sortDrag;
sortList.onkeydown = (event) => {
  if (sortDrag || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const from = sortKeys.indexOf(event.target.dataset.key);
  moveSortKey(from, from + (event.key === "ArrowUp" ? -1 : 1));
};
sortList.onpointerdown = (event) => {
  const row = event.target.closest("button");
  if (!row || event.button !== 0 || sortDrag) return;
  const from = sortKeys.indexOf(row.dataset.key);
  sortList.setPointerCapture(event.pointerId);
  sortDrag = { id: event.pointerId, from, to: from, y: event.clientY, height: row.offsetHeight };
  row.classList.add("moving");
};
sortList.onpointermove = (event) => {
  const drag = sortDrag;
  if (!drag || drag.id !== event.pointerId) return;
  const { from, height } = drag;
  const last = sortKeys.length - 1;
  const dy = Math.max(-from * height, Math.min((last - from) * height, event.clientY - drag.y));
  drag.to = from + Math.round(dy / height);
  [...sortList.children].forEach((row, i) => {
    let shift = 0;
    if (i === from) shift = dy;
    else if (i > from && i <= drag.to) shift = -height;
    else if (i < from && i >= drag.to) shift = height;
    row.style.transform = `translateY(${shift}px)`;
  });
};
function endSortDrag(event) {
  if (!sortDrag || (event.pointerId != null && event.pointerId !== sortDrag.id)) return;
  const { from, to } = sortDrag;
  sortDrag = null;
  for (const row of sortList.children) {
    row.classList.remove("moving");
    row.style.transform = "";
  }
  if (event.type === "pointerup") moveSortKey(from, to);
}
sortList.onpointerup = sortList.onlostpointercapture = sortList.onpointercancel = endSortDrag;
$("settings").addEventListener("close", endSortDrag);

function order(a, b) {
  for (const key of sortKeys) {
    let diff;
    if (key === "rank") diff = b.rank - a.rank || (b.peak ?? 0) - (a.peak ?? 0);
    else if (key === "created") diff = a.created - b.created;
    else if (a.done && b.done) diff = b.done - a.done;
    else diff = (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity);
    if (diff) return diff;
  }
  return 0;
}
// Keep derived project values out of the stored project and its backup.
function projectSortKey(project) {
  let peak = 0, dueAt = Infinity;
  for (const task of project.tasks) {
    if (task.done) continue;
    peak = Math.max(peak, task.rank);
    dueAt = Math.min(dueAt, task.dueAt ?? Infinity);
  }
  return { project, peak, dueAt, rank: project.rank, created: project.created };
}
const check = (x) =>
  '<input type="checkbox" aria-label="完成 ' +
  esc(x.title) +
  '" data-check="' +
  x.id +
  '" ' +
  (x.done ? "checked" : "") +
  ">";
const title = (x) =>
  '<button class="plain name" title="优先级 · ' +
  labels[x.rank] +
  '" data-edit="' +
  x.id +
  '">' +
  esc(x.title) +
  "</button>";
const lanes = new Map();
const rowMarkup = new WeakMap();
let popup;
function dismiss() {
  if (!popup) return;
  clearTimeout(popup.leave);
  popup.anchor.setAttribute("aria-expanded", "false");
  popup.panel.remove();
  popup = null;
}
function showList(anchor, items, completed, heading) {
  const repeat = popup?.anchor === anchor;
  dismiss();
  if (repeat) return;
  const panel = document.createElement("div");
  panel.className = "task-list" + (completed ? " done" : "");
  panel.tabIndex = -1;
  panel.setAttribute("role", "region");
  const label = heading || (completed ? "已完成" : "更多待办");
  panel.setAttribute("aria-label", label);
  panel.innerHTML =
    "<small>" +
    esc(label) +
    " · " +
    items.length +
    "</small>" +
    items
      .map(
        (t) =>
          '<div class="row">' +
          (heading ? "" : check(t)) +
          '<button class="plain" data-edit="' +
          t.id +
          '">' +
          esc(t.title) +
          "</button></div>",
      )
      .join("") +
    (items.length ? "" : "<p>暂无已完成任务</p>");
  $("board").append(panel);
  popup = { panel, anchor };
  anchor.setAttribute("aria-expanded", "true");
  const r = anchor.getBoundingClientRect();
  panel.style.left =
    Math.max(8, Math.min(r.left, innerWidth - panel.offsetWidth - 16)) + "px";
  const below = innerHeight - r.bottom - 16;
  const above = r.top - 16;
  const up = below < panel.offsetHeight && above > below;
  panel.style.maxHeight = Math.max(90, up ? above : below) + "px";
  panel.style.top = (up ? r.top - panel.offsetHeight - 6 : r.bottom + 6) + "px";
  if (!heading) panel.focus({ preventScroll: true });
  return panel;
}
for (const event of ["pointerdown", "focusin"])
  document.addEventListener(event, (e) => {
    if (
      popup &&
      !popup.panel.contains(e.target) &&
      !popup.anchor.contains(e.target)
    )
      dismiss();
  });
window.addEventListener("blur", dismiss);
window.addEventListener("scroll", dismiss);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && popup) {
    const { anchor } = popup;
    dismiss();
    anchor.focus();
  }
});
const minCard = 84,
  maxCard = 200;
const clampCard = (n) => Math.max(minCard, Math.min(maxCard, Math.round(n)));
const sizeKey = "task-note.card-size";
function storeSize(size) {
  try {
    if (size) localStorage.setItem(sizeKey, String(size));
    else localStorage.removeItem(sizeKey);
  } catch {
    notify("无法记住项目栏高度");
  }
}
function resizeBoard(size) {
  const board = $("board");
  if (size) board.style.setProperty("--card-size", size + "px");
  else board.style.removeProperty("--card-size");
  board.classList.toggle("compact", !!size && size < 108);
  fitLanes();
}
try {
  const saved = Number(localStorage.getItem(sizeKey));
  if (saved) resizeBoard(clampCard(saved));
} catch {}
function fitLanes() {
  dismiss();
  const rows = $("board").querySelectorAll(".lane");
  if (!rows.length) return;
  const lane = rows[0];
  const gap = parseFloat(getComputedStyle(lane).columnGap);
  const space =
    lane.getBoundingClientRect().width -
    lane.querySelector(".box").offsetWidth -
    lane.querySelector(".add").offsetWidth -
    gap;
  const moreWidth = parseFloat(
    getComputedStyle(lane.querySelector(".more")).width,
  );
  const size = lane.querySelector(".box").offsetHeight;
  const unit = size + gap;
  rows.forEach((row) => {
    const button = row.querySelector(".more");
    const cards = row.querySelectorAll(".card");
    const count =
      cards.length * unit <= space
        ? cards.length
        : Math.max(0, Math.floor((space - moreWidth - gap) / unit));
    cards.forEach((node, j) => {
      if (node.hidden !== j >= count) node.hidden = j >= count;
    });
    button.hidden = count === cards.length;
    if (!button.hidden)
      button.textContent = "另 " + (cards.length - count) + " 项";
    lanes.get(button.dataset.more).count = count;
    row.nextElementSibling.setAttribute("aria-valuenow", size);
  });
}

function bindResize(section) {
  const handle = section.querySelector(".resize-line");
  let drag, frame;
  function reset() {
    resizeBoard(null);
    storeSize(null);
  }
  handle.ondblclick = reset;
  handle.onkeydown = (e) => {
    if (e.key === "Enter") return reset();
    if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const size = clampCard(
      +handle.getAttribute("aria-valuenow") + (e.key === "ArrowUp" ? -4 : 4),
    );
    resizeBoard(size);
    storeSize(size);
  };
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    handle.setPointerCapture(e.pointerId);
    drag = {
      id: e.pointerId,
      y: e.pageY,
      // Every row above this line grows by the same amount.
      rowsAbove:
        [...$("board").querySelectorAll("section")].indexOf(section) + 1,
      start: section.querySelector(".box").offsetHeight,
    };
    handle.classList.add("dragging");
  };
  handle.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) return;
    drag.size = clampCard(drag.start + (e.pageY - drag.y) / drag.rowsAbove);
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        resizeBoard(drag.size);
      });
  };
  handle.onpointerup =
    handle.onlostpointercapture =
    handle.onpointercancel =
      (e) => {
        if (drag?.id !== e.pointerId) return;
        cancelAnimationFrame(frame);
        frame = 0;
        handle.classList.remove("dragging");
        if (drag.size && section.isConnected) {
          resizeBoard(drag.size);
          storeSize(drag.size);
        }
        drag = null;
      };
}
let resizeFrame;
window.addEventListener("resize", () => {
  if (resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    drawSchedule();
    fitLanes();
  });
});
document.addEventListener("keydown", (e) => {
  if (
    (e.metaKey || e.ctrlKey) &&
    e.key.toLowerCase() === "f" &&
    !$("settings").open &&
    !$("editor").open
  ) {
    e.preventDefault();
    $("search").focus();
    $("search").select();
  }
});
const hourMs = 3600000;
const pad = (n) => String(n).padStart(2, "0");
function localDay(d) {
  return [
    String(d.getFullYear()).padStart(4, "0"),
    pad(d.getMonth() + 1),
    pad(d.getDate()),
  ].join("-");
}
function validDue(value) {
  const d = new Date(value);
  return (
    Number.isSafeInteger(value) &&
    d.getFullYear() >= 1 &&
    d.getFullYear() <= 9999 &&
    !d.getMinutes() &&
    !d.getSeconds() &&
    !d.getMilliseconds()
  );
}
for (let h = 0; h < 24; h++)
  $("dueHour").add(new Option(pad(h) + ":00", pad(h)));
function setDue(value) {
  const d = value == null ? null : new Date(value);
  $("dueDay").value = d ? localDay(d) : "";
  $("dueHour").value = d ? pad(d.getHours()) : "18";
  $("dueDay").disabled = $("dueHour").disabled = $("dueControls").hidden = !d;
  $("addDue").hidden = !!d;
}
$("addDue").onclick = () => {
  const next = new Date();
  next.setHours(next.getHours() + 1, 0, 0, 0);
  setDue(next.getTime());
  $("form").dispatchEvent(new Event("input"));
};
$("clearDue").onclick = () => {
  setDue(null);
  $("form").dispatchEvent(new Event("input"));
};
function selectedDue() {
  const day = $("dueDay").value;
  return day
    ? new Date(day + "T" + $("dueHour").value + ":00:00").getTime()
    : null;
}
function dueWarning(current, due) {
  let count = 0;
  if (due != null && !current?.done) {
    for (const project of data) {
      if (project.done) continue;
      for (const t of project.tasks)
        if (t.id !== current?.id && !t.done && t.dueAt === due) count++;
    }
  }
  return count >= 2 ? `该时段已有 ${count} 个任务，请合理安排时间。` : "";
}
function updateDueWarning(current) {
  $("dueWarning").textContent = dueWarning(current, selectedDue());
}
function dueLabel(value) {
  const d = new Date(value);
  return localDay(d) + " " + pad(d.getHours()) + ":00";
}
function pointTip(dot, text) {
  const tip = $("pointTip");
  const rect = dot.getBoundingClientRect();
  tip.textContent = text;
  tip.hidden = false;
  tip.style.left =
    Math.min(innerWidth - tip.offsetWidth - 8,
      Math.max(8, rect.left + 11 - tip.offsetWidth / 2)) + "px";
  tip.style.top =
    (rect.top > tip.offsetHeight + 12
      ? rect.top - tip.offsetHeight - 5
      : rect.bottom + 5) + "px";
}
const segments = [...$("schedule").children];
let dueDrag;
function cancelDueDrag() {
  if (!dueDrag) return;
  const { dot, pointer, marker, panel } = dueDrag;
  dueDrag = null;
  marker?.remove();
  panel?.classList.remove("dragging-time");
  dot.classList.remove("moving");
  dot.style.removeProperty("transform");
  $("pointTip").hidden = true;
  if (dot.hasPointerCapture(pointer)) dot.releasePointerCapture(pointer);
}
window.addEventListener("blur", cancelDueDrag);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancelDueDrag();
});
function bindDueDrag(dot, task, edges, now, panel) {
  let moved = false;
  dot.addEventListener("click", (e) => {
    if (moved && e.detail) e.stopImmediatePropagation();
  }, true);
  dot.onpointerdown = (e) => {
    if (busy || dueDrag || e.button !== 0 || !e.isPrimary) return;
    moved = false;
    dot.setPointerCapture(e.pointerId);
    dueDrag = {
      dot, panel, pointer: e.pointerId, start: e.clientX, startY: e.clientY,
      bar: $("schedule").getBoundingClientRect(),
      center: dot.getBoundingClientRect().left + 11,
      rects: segments.map((s) => s.getBoundingClientRect()),
      due: task.dueAt,
    };
  };
  dot.onpointermove = (e) => {
    const d = dueDrag;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.start;
    if (!moved && Math.abs(dx) < 4 && (!panel || Math.abs(e.clientY - d.startY) < 4)) return;
    if (panel && !moved) {
      panel.classList.add("dragging-time");
      const marker = document.createElement("span");
      marker.className = "due-marker";
      marker.style.top = d.bar.top + d.bar.height / 2 - 11 + "px";
      document.body.append(marker);
      d.marker = marker;
    }
    moved = true;
    // Invert placement within each time segment, keeping the original grab offset.
    const x = panel ? e.clientX : d.center + dx;
    const i = d.rects.findIndex((r, j) => x < r.right || j === d.rects.length - 1);
    const r = d.rects[i];
    const fraction = Math.max(0, Math.min(1, (x - r.left - 11) / Math.max(1, r.width - 22)));
    const hours = edges[i] + fraction * (edges[i + 1] - edges[i]);
    const raw = now + hours * hourMs;
    const due = !panel && Math.abs(dx) < 1 ? task.dueAt :
      task.dueAt + Math.round((raw - task.dueAt) / hourMs) * hourMs;
    if (!validDue(due)) return;
    d.due = due;
    const left = Math.max(d.rects[0].left + 11, Math.min(x, d.rects.at(-1).right - 11));
    if (panel) {
      d.marker.style.left = left - 11 + "px";
    } else {
      dot.classList.add("moving");
      dot.style.transform = "translateX(" + (left - d.center) + "px)";
    }
    pointTip(d.marker || dot, dueLabel(due) + " " + dueWarning(task, due));
  };
  dot.onpointercancel = dot.onlostpointercapture = (e) => {
    if (dueDrag?.pointer === e.pointerId && dueDrag.dot === dot) cancelDueDrag();
  };
  dot.onpointerup = (e) => {
    if (dueDrag?.pointer !== e.pointerId) return;
    const { due, bar } = dueDrag;
    cancelDueDrag();
    if (panel && moved) {
      dismiss();
      if (e.clientX < bar.left || e.clientX > bar.right ||
          e.clientY < bar.top - 8 || e.clientY > bar.bottom + 8) return;
    }
    if (!moved || due === task.dueAt) return;
    commit("已调整至 " + dueLabel(due) + " " + dueWarning(task, due), () => {
      task.dueAt = due;
      task.updated = Date.now();
    });
  };
}
function bindDueGroup(dot, items, when, mixed, edges, now) {
  function leave() {
    if (popup?.anchor !== dot || dueDrag) return;
    clearTimeout(popup.leave);
    popup.leave = setTimeout(() => {
      if (popup?.anchor === dot && !dueDrag) dismiss();
    }, 220);
  }
  function open() {
    if (busy || dueDrag) return;
    if (popup?.anchor === dot) {
      clearTimeout(popup.leave);
      return;
    }
    $("pointTip").hidden = true;
    const entries = items.map(({ project, task }) => ({
      id: task.id,
      title: (mixed ? dueLabel(task.dueAt) + " · " : "") +
        project.title + " · " + task.title,
    }));
    const panel = showList(dot, entries, false, when);
    panel.classList.add("due-list");
    panel.onmouseenter = () => clearTimeout(popup?.leave);
    panel.onmouseleave = leave;
    panel.querySelectorAll("[data-edit]").forEach((button, index) => {
      bindDueDrag(button, items[index].task, edges, now, panel);
    });
  }
  dot.onmouseenter = open;
  dot.onmouseleave = leave;
  dot.onclick = () => {
    open();
    if (popup?.anchor === dot) popup.panel.focus({ preventScroll: true });
  };
}
function drawSchedule() {
  cancelDueDrag();
  if (popup?.anchor.classList.contains("due-group")) dismiss();
  const now = Date.now();
  const q = $("search").value.trim().toLowerCase();
  const points = [];
  for (const project of data) {
    if (project.done) continue;
    const showAll = project.title.toLowerCase().includes(q);
    for (const task of project.tasks) {
      if (
        task.done ||
        task.dueAt == null ||
        (!showAll && !task.title.toLowerCase().includes(q))
      )
        continue;
      points.push({ project, task, hours: (task.dueAt - now) / hourMs });
    }
  }
  $("pointTip").hidden = true;
  if (!points.length) {
    segments.forEach((segment) => {
      segment.replaceChildren();
    });
    return;
  }
  points.sort((a, b) => a.hours - b.hours || order(a.task, b.task));
  // The outer intervals have no fixed limit. Fit their extent to the scheduled tasks.
  const edges = [
    Math.min(-24, points[0].hours),
    0,
    24,
    72,
    168,
    Math.max(336, points.at(-1).hours),
  ];
  const widths = segments.map((s) => s.clientWidth);
  const tracks = segments.map(() => []);
  const buttons = [];
  // Keep exact time positions. Only combine nearby slots if all three rows are full.
  const slots = new Map();
  for (const point of points) {
    const key = point.task.dueAt;
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key).push(point);
  }
  for (const slot of slots.values()) {
    const { hours } = slot[0];
    const i =
      hours < 0 ? 0 : hours <= 24 ? 1 : hours <= 72 ? 2 : hours <= 168 ? 3 : 4;
    const fraction = (hours - edges[i]) / (edges[i + 1] - edges[i]);
    const left = Math.round(fraction * Math.max(0, widths[i] - 22));
    const rows = tracks[i];
    const count = slot.length === 2 ? 2 : 1;
    const free = [0, 1, 2].filter((row) => (rows[row] ?? -22) + 22 <= left);
    if (free.length < count) {
      buttons.at(-1).items.push(...slot);
      continue;
    }
    for (let n = 0; n < count; n++) {
      const row = free[n];
      rows[row] = left;
      const items = count === 2 ? [slot[n]] : slot;
      buttons.push({ i, row, left, items });
    }
  }
  segments.forEach((s) => s.replaceChildren());
  for (const { i, row, left, items } of buttons) {
    const { task, project } = items[0];
    const group = items.length > 1;
    const mixed = task.dueAt !== items.at(-1).task.dueAt;
    const when = mixed ? "相邻时段" : dueLabel(task.dueAt);
    const label = group
      ? when + " · 查看任务列表"
      : project.title + " · " + task.title + "　" + when;
    const dot = document.createElement("button");
    dot.className = group ? "due-dot due-group" : "due-dot";
    if (group) dot.setAttribute("aria-expanded", "false");
    dot.dataset.task = task.id;
    dot.setAttribute("aria-label", label);
    dot.style.left = left + "px";
    if (group) {
      bindDueGroup(dot, items, when, mixed, edges, now);
    } else {
      dot.onclick = () => {
        if (busy) return;
        $("pointTip").hidden = true;
        edit(task, project);
      };
      bindDueDrag(dot, task, edges, now);
      dot.onmouseenter = dot.onfocus = () => {
        if (!dueDrag) pointTip(dot, label);
      };
      dot.onmouseleave = dot.onblur = () => {
        if (!dueDrag) $("pointTip").hidden = true;
      };
    }
    const depth = tracks[i].length;
    const height = depth === 3 ? 17 : 22;
    dot.style.height = height + "px";
    dot.style.top = (52 - depth * height) / 2 + row * height + "px";
    segments[i].append(dot);
  }
}
const futureKey = "task-note.future-tasks";
const futureControls = $("futureTasks").querySelectorAll("input, select");
let nextNear = Infinity;
// Example dates are offsets in days. No board records are used in the preview.
const samples = [
  { title: "需求文档", rank: 3, created: 2, dueAt: 4 },
  { title: "接口联调", rank: 2, created: 3, dueAt: 1 },
  { title: "算力支持", rank: 1, created: 1, dueAt: 14 },
];
function previewTasks() {
  const lane = $("sampleLane");
  const cards = [...samples];
  sortTasks(cards, futureDays);
  lane.replaceChildren(...cards.map(task => {
    const card = document.createElement("span");
    card.className = "sample-card";
    card.classList.toggle("future", task.dueAt > futureDays);
    card.textContent = task.title;
    card.title = `优先级${labels[task.rank]} · ${task.dueAt} 天后到期`;
    return card;
  }));
}
function sortTasks(tasks, cutoff) {
  tasks.sort(order);
  if ($("futureSide").value === "right")
    tasks.sort((a, b) => Number(a.dueAt > cutoff) - Number(b.dueAt > cutoff));
}
function paintFuture() {
  for (const id of ["futureBlur", "futureFade"]) {
    const range = $(id);
    range.disabled = !$(id + "On").checked;
    range.style.setProperty("--level", range.value + "%");
    $(id + "Value").value = range.value + "%";
  }
  const blur = $("futureBlur").disabled ? 0 : $("futureBlur").valueAsNumber;
  const fade = $("futureFade").disabled ? 0 : $("futureFade").valueAsNumber;
  for (const target of [$("board"), $("sampleLane")]) {
    target.classList.toggle("future-right", $("futureSide").value === "right");
    target.style.setProperty("--future-filter", blur ? `blur(${blur / 25}px)` : "none");
    target.style.setProperty("--future-opacity", (100 - fade) / 100);
  }
}
try {
  const saved = JSON.parse(localStorage.getItem(futureKey) || "{}");
  for (const control of futureControls) {
    const value = saved[control.id];
    if (control.type === "checkbox") {
      if (typeof value === "boolean") control.checked = value;
    } else if (control.type === "select-one") {
      if (value === "left" || value === "right") control.value = value;
    } else if (Number.isSafeInteger(value) && value >= Number(control.min)) {
      control.value = value;
    }
  }
} catch {}
let futureDays = $("futureDays").valueAsNumber;
paintFuture();
previewTasks();
$("futureTasks").oninput = ({ target }) => {
  if (target === $("futureDays")) {
    if (!target.validity.valid || !Number.isSafeInteger(target.valueAsNumber)) return;
    futureDays = target.valueAsNumber;
  }
  paintFuture();
  if (target === $("futureDays") || target === $("futureSide")) {
    previewTasks();
    render();
  }
  const saved = {
    futureDays,
    futureSide: $("futureSide").value,
    futureBlurOn: $("futureBlurOn").checked,
    futureBlur: $("futureBlur").valueAsNumber,
    futureFadeOn: $("futureFadeOn").checked,
    futureFade: $("futureFade").valueAsNumber,
  };
  try {
    localStorage.setItem(futureKey, JSON.stringify(saved));
    $("futureError").textContent = "";
  } catch {
    $("futureError").textContent = "远期任务设置仅本次有效，无法保存到本机。";
  }
};
$("futureDays").onblur = () => { $("futureDays").value = futureDays; };

let lastMinute = Math.floor(Date.now() / 60000);
function tickSchedule() {
  const minute = Math.floor(Date.now() / 60000);
  if (dueDrag || minute === lastMinute || $("editor").open || popup) return;
  lastMinute = minute;
  const focused = document.activeElement?.dataset.task;
  if (Date.now() >= nextNear) render();
  else if ($("schedule").querySelector(".due-dot")) drawSchedule();
  if (focused)
    $("timeline")
      .querySelector(`[data-task="${focused}"]`)
      ?.focus({ preventScroll: true });
}
setInterval(tickSchedule, 10000);
window.addEventListener("focus", tickSchedule);
window.addEventListener(
  "scroll",
  () => {
    $("pointTip").hidden = true;
  },
  true,
);

function render() {
  drawSchedule();
  renderBin();
  dismiss();
  lanes.clear();
  const horizon = futureDays * 24 * hourMs;
  const cutoff = Date.now() + horizon;
  nextNear = Infinity;
  const isFuture = (task) => task.dueAt != null && task.dueAt > cutoff;
  const q = $("search").value.trim().toLowerCase(),
    match = (x) => x.title.toLowerCase().includes(q);
  const active = data.filter((p) => !p.done),
    past = data.filter((p) => p.done).sort(order);
  $("info").textContent =
    active.length +
    " 个项目  ·  " +
    active.flatMap((p) => p.tasks).filter((t) => !t.done).length +
    " 个待办";
  const addTask = (p) => `<button class="add" aria-label="添加任务" data-add="${p.id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></button>`;
  function lane(p) {
    const list = p.tasks.filter((t) => match(p) || match(t)),
      todo = list.filter((t) => !t.done),
      done = list.filter((t) => t.done).sort(order);
    for (const task of todo) {
      if (isFuture(task)) nextNear = Math.min(nextNear, task.dueAt - horizon);
    }
    sortTasks(todo, cutoff);
    lanes.set(p.id, { todo, done });
    return `<section><div class="row">${check(p)}${title(p)}</div>
 <div class="lane"><button class="box" data-box="${p.id}" title="已完成任务" aria-label="已完成 ${done.length} 项" aria-expanded="false"><svg width="21" height="21" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v12h14V8M10 12h4"/></svg>${done.length}</button>
 ${todo.map((t) => `<div class="card${isFuture(t) ? " future" : ""}" data-edit="${t.id}" title="${esc(t.title)} · 优先级${labels[t.rank]}">${check(t)}<button class="title" aria-label="${esc(t.title)}，优先级${labels[t.rank]}">${esc(t.title)}</button></div>`).join("")}
 <button class="more" data-more="${p.id}" aria-expanded="false" hidden>更多</button>
 ${addTask(p)}</div>
 <div class="resize-line" role="separator" tabindex="0" aria-label="调整所有项目栏高度" aria-valuemin="${minCard}" aria-valuemax="${maxCard}" title="拖动调整所有项目栏高度，双击恢复默认"></div></section>`;
  }
  const visible = (p) => match(p) || p.tasks.some(match);
  const rows = active.filter(visible).map(projectSortKey).sort(order)
    .map(({ project }) => lane(project));
  if (!q && !active.length) {
    rows.push(
      '<div class="empty"><span class="brand"><img src="mark.svg" alt="" width="54" height="54"></span><h2>创建新项目</h2><p class="meta">每个项目一行，任务按优先级从左到右排列。</p><button class="primary" data-new>＋ 新建项目</button></div>',
    );
  }
  const old = past.filter(visible);
  if (old.length) {
    rows.push(
      '<button class="quiet" data-past>已完成项目 · ' +
        old.length +
        (archived || q ? " ▴" : " ▾") +
        "</button>",
    );
    if (archived || q) {
      const chips = old.map((p) =>
        `<div class="row archived-project">${check(p)}${title(p)}${addTask(p)}</div>`
      );
      rows.push(`<div class="archived-projects">${chips.join("")}</div>`);
    }
  }
  if (!rows.length) rows.push('<div class="empty">没有匹配的标题</div>');
  // Keep unchanged rows in place, including their controls and keyboard focus.
  const board = $("board");
  const existing = new Map(
    Array.from(board.children, (node) => [rowMarkup.get(node), node]),
  );
  rows.forEach((markup, index) => {
    let node = existing.get(markup);
    if (!node) {
      const template = document.createElement("template");
      template.innerHTML = markup;
      node = template.content.firstElementChild;
      if (node.matches("section")) bindResize(node);
      rowMarkup.set(node, markup);
    }
    if (board.children[index] !== node)
      board.insertBefore(node, board.children[index] || null);
  });
  while (board.children.length > rows.length) board.lastElementChild.remove();
  fitLanes();
}
function locate(id) {
  const row = $("board")
    .querySelector('[data-edit="' + id + '"]')
    ?.closest("section, .archived-project");
  if (row) {
    $("board").querySelector(".locate")?.classList.remove("locate");
    row.classList.add("locate");
    row.scrollIntoView?.({ block: "nearest" });
  }
}
async function commit(msg, fn, allowUndo = true) {
  if (busy) return false;
  const before = JSON.stringify(data);
  const previousTrash = trash;
  busy = true;
  try {
    fn();
    if (!writable) throw Error("无法写入，请先导出备份");
    const body = JSON.stringify(data);
    let warning;
    if (native) {
      const result = await native.postMessage({
        op: "write",
        revision,
        body,
        trash: JSON.stringify(trash),
      });
      warning = result.warning;
      revision++;
    } else localStorage.setItem(key, JSON.stringify({ data, trash }));
    $("warn").textContent = warning || "";
    if (msg)
      notify(
        msg,
        allowUndo
          ? () =>
              commit(
                "已撤销",
                () => {
                  data = JSON.parse(before);
                  trash = previousTrash.filter(retained);
                },
                false,
              )
          : null,
      );
    return true;
  } catch (e) {
    data = JSON.parse(before);
    trash = previousTrash;
    // Roll back the native checkbox toggle even if the row markup is unchanged.
    $("board")
      .querySelectorAll("[data-check]")
      .forEach((input) => (input.checked = input.defaultChecked));
    $("warn").textContent = $("formError").textContent = "未保存。" + e.message;
    if ($("editor").open) {
      $("form").querySelector(".primary").disabled = true;
      $("remove").disabled = true;
      $("openNote").disabled = true;
    }
    return false;
  } finally {
    busy = false;
    render();
  }
}
function updateRefSummary() {
  const rows = refs();
  $("refCount").textContent = rows.length || "";
  const first = rows[0];
  $("refSummary").textContent = first
    ? [first.agent, first.name || first.project || first.id].filter(Boolean).join(" · ")
    : "";
  $("refSummary").title = rows.map(r =>
    [r.agent, r.project, r.name].filter(Boolean).join(" · ")
  ).join("\n");
}
function showRefs(open) {
  $("toggleRefs").setAttribute("aria-expanded", String(open));
  $("refs").hidden = !open;
  updateRefSummary();
}
$("toggleRefs").onclick = () => showRefs($("refs").hidden);
$("refSummary").onclick = () => showRefs(true);
$("refs").oninput = updateRefSummary;
$("refs").onchange = updateRefSummary;
function addRef(parent, r = {}) {
  const task = !!parent;
  const row = document.createElement("div");
  const fields = {
    agent: "工具",
    project: "项目",
    ...(task ? { name: "对话" } : { name: "备注" }),
    id: "ID（可选）",
  };
  for (const [field, label] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.dataset.field = field;
    input.value = r[field] || "";
    row.append(input);
  }
  const choices = (parent?.refs || []).filter((x) => x.agent || x.project);
  if (choices.length) {
    const picker = document.createElement("select");
    picker.setAttribute("aria-label", "关联工具和项目");
    const [agent, project] = row.querySelectorAll("input");
    picker.add(new Option("选择关联项目", ""));
    choices.forEach((x, i) =>
      picker.add(
        new Option(
          [x.agent, x.project, x.name].filter(Boolean).join(" / "),
          String(i),
        ),
      ),
    );
    picker.add(new Option("手动填写", "custom"));
    const match = choices.findIndex(
      (x) =>
        (x.agent || "") === agent.value && (x.project || "") === project.value,
    );
    picker.value =
      match >= 0
        ? String(match)
        : agent.value || project.value
          ? "custom"
          : choices.length === 1
            ? "0"
            : "";
    const sync = () => {
      const custom = picker.value === "custom";
      agent.hidden = project.hidden = !custom;
      if (!custom) {
        const selected = choices[picker.value];
        agent.value = selected?.agent || "";
        project.value = selected?.project || "";
      }
    };
    picker.onchange = sync;
    row.prepend(picker);
    sync();
  }
  const del = document.createElement("button");
  del.type = "button";
  del.textContent = "×";
  del.setAttribute("aria-label", "移除关联");
  del.onclick = () => {
    row.remove();
    showRefs(!!$("refs").children.length);
  };
  row.append(del);
  $("refs").append(row);
  return row;
}
function refs() {
  return Array.from($("refs").children, (row) =>
    Object.fromEntries(
      Array.from(row.querySelectorAll("input"), (i) => [
        i.dataset.field,
        i.value.trim(),
      ]),
    ),
  ).filter((r) => Object.values(r).some(Boolean));
}
function draft() {
  return JSON.stringify([
    $("name").value,
    $("rank").value,
    $("dueDay").value,
    $("dueHour").value,
    $("note").value,
    $("progressText").value,
    progressRows.map(r => [r.text, r.deleted]),
    refs(),
  ]);
}
let uploading = false;
function imageStatus(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle("error", error);
}
function picgoPort() {
  const input = $("picgoPort");
  if (!input.checkValidity()) throw Error("端口须为 1 到 65535 的整数。");
  return input.valueAsNumber;
}
if (native) {
  document.querySelector('[aria-controls="uploads"]').hidden = false;
  const service = $("imageService");
  const port = $("picgoPort");
  const pref = "task-note.picgo";
  try {
    const saved = JSON.parse(localStorage.getItem(pref));
    if (saved) {
      port.value = saved.port;
      service.value = saved.enabled ? "picgo" : "";
    }
  } catch {
    imageStatus("picgoStatus", "无法读取图床设置。", true);
  }
  service.onchange = port.onchange = () => {
    try {
      const enabled = service.value === "picgo";
      localStorage.setItem(pref, JSON.stringify({
        enabled, port: enabled ? picgoPort() : port.valueAsNumber || 36677,
      }));
      imageStatus("picgoStatus", "");
    } catch (e) {
      imageStatus("picgoStatus", "设置未保存。" + e.message, true);
    }
  };
  $("checkPicgo").onclick = async () => {
    $("checkPicgo").disabled = true;
    imageStatus("picgoStatus", "正在检查…");
    try {
      await native.postMessage({ op: "picgoCheck", port: picgoPort() });
      imageStatus("picgoStatus", "已连接 PicGo。");
    } catch (e) {
      imageStatus("picgoStatus", e.message, true);
    } finally {
      $("checkPicgo").disabled = false;
    }
  };
}
async function uploadImage(file, port) {
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type))
    throw Error("支持 PNG、JPEG、GIF 和 WebP 图片。");
  if (file.size > 20 * 1024 * 1024) throw Error("单张图片不能超过 20 MB。");
  const body = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("无法读取图片。"));
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.readAsDataURL(file);
  });
  const result = await native.postMessage({ op: "picgoUpload", port, type: file.type, body });
  let url;
  try {
    url = new URL(result);
  } catch {}
  if (!url || !["https:", "http:"].includes(url.protocol))
    throw Error("PicGo 未返回有效的图片网址，请检查图床记录。");
  return "![图片](" + url.href.replaceAll("(", "%28").replaceAll(")", "%29") + ")";
}
async function pasteImages(event) {
  if (!native) return;
  const files = [...(event.clipboardData?.files || [])].filter(f => f.type.startsWith("image/"));
  if (!files.length) return;
  event.preventDefault();
  event.stopPropagation();
  if (uploading || busy) return;
  if ($("imageService").value !== "picgo") {
    imageStatus("imageStatus", "请先在设置的「图床」中开启 PicGo 自动上传。");
    return;
  }
  const note = $("note");
  const controls = [$("remove"), $("openNote"), $("form").querySelector(".primary")];
  const disabled = controls.map(b => b.disabled);
  let range = noteEditor?.selection();
  let start = note.selectionStart, end = note.selectionEnd;
  uploading = note.readOnly = true;
  noteEditor?.readOnly(true);
  controls.forEach(b => b.disabled = true);
  try {
    const port = picgoPort();
    await native.postMessage({ op: "picgoCheck", port });
    for (const [i, file] of files.entries()) {
      imageStatus("imageStatus", "正在上传图片 " + (i + 1) + "/" + files.length + "…");
      const link = await uploadImage(file, port);
      const text = (i ? "\n" : "") + link;
      if (noteEditor) {
        noteEditor.insert(text, range);
        range = noteEditor.selection();
      } else {
        note.setRangeText(text, start, end, "end");
        start = end = note.selectionEnd;
        note.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    imageStatus("imageStatus", "图片已上传，链接已插入正文。");
  } catch (e) {
    imageStatus("imageStatus", e.message, true);
  } finally {
    uploading = note.readOnly = false;
    noteEditor?.readOnly(false);
    controls.forEach((b, i) => b.disabled = disabled[i]);
  }
}
const noteEditor = window.createNoteEditor?.($("note"), pasteImages);
if (!noteEditor) $("note").addEventListener("paste", pasteImages);

const saveKey = $("saveKey");
const saveKeyPref = "task-note.save-key";
const saveButton = $("form").querySelector(".primary");
function updateSaveShortcut() {
  const shifted = saveKey.value === "shift";
  saveButton.title = shifted ? "Shift + 回车保存" : "回车保存";
  saveButton.setAttribute("aria-keyshortcuts", shifted ? "Shift+Enter" : "Enter");
}
try {
  if (localStorage.getItem(saveKeyPref) === "enter") saveKey.value = "enter";
} catch {
  // The default still works when browser storage is unavailable.
}
updateSaveShortcut();
saveKey.onchange = () => {
  updateSaveShortcut();
  try {
    localStorage.setItem(saveKeyPref, saveKey.value);
    $("keyError").textContent = "";
  } catch {
    $("keyError").textContent = "快捷键仅在本次打开时有效，无法保存到本机。";
  }
};

// Handle save before CodeMirror processes Enter. Leave line breaks to the editor.
$("form").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  // Leave candidate confirmation to the IME, without invoking editor keymaps.
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const field = event.target;
  const body = field.matches("textarea") || field.closest(".cm-content");
  if (!body && !field.matches('input[type="text"], input:not([type])')) return;
  const saving = event.shiftKey === (saveKey.value === "shift");
  if (body && !saving) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || busy || uploading) return;
  if (saving) {
    if (!saveButton.disabled) $("form").requestSubmit(saveButton);
  } else if (field === $("name")) {
    ($("form").querySelector(".cm-content") || $("note")).focus();
  }
}, true);

// The stored array stays untouched until the task is saved. Use the original
// index so records with identical timestamps can be edited independently.
let progressRows = [];
const progressMenu = $("progressMenu");
let menuTrigger, statusTimer;
function hideProgressMenu() {
  progressMenu.hidden = true;
  menuTrigger?.setAttribute("aria-expanded", "false");
  menuTrigger = null;
  progressMenu.onclick = null;
}
function openProgressMenu(button, action, point) {
  const repeat = menuTrigger === button && !point;
  hideProgressMenu();
  if (repeat) return;
  menuTrigger = button;
  button.setAttribute("aria-expanded", "true");
  const rect = button.getBoundingClientRect();
  progressMenu.hidden = false;
  const { offsetWidth: w, offsetHeight: h } = progressMenu;
  const left = point ? point.clientX : rect.right - w;
  const top = point ? point.clientY : rect.bottom;
  progressMenu.style.left = Math.max(6, Math.min(left, innerWidth - w - 6)) + "px";
  progressMenu.style.top = Math.max(6, top + h < innerHeight - 6 ? top : top - h - (point ? 0 : rect.height)) + "px";
  progressMenu.onclick = event => {
    const key = event.target.dataset.action;
    if (!key) return;
    hideProgressMenu();
    action(key);
  };
  progressMenu.firstElementChild.focus({ preventScroll: true });
}
$("editor").addEventListener("pointerdown", event => {
  if (menuTrigger && !progressMenu.contains(event.target) && !menuTrigger.contains(event.target))
    hideProgressMenu();
});
$("editor").addEventListener("scroll", hideProgressMenu, true);
$("editor").addEventListener("close", hideProgressMenu);
window.addEventListener("resize", hideProgressMenu);
progressMenu.onfocusout = event => {
  if (event.relatedTarget && !progressMenu.contains(event.relatedTarget)) hideProgressMenu();
};
progressMenu.onkeydown = event => {
  if (event.key === "Escape") {
    event.preventDefault();
    const trigger = menuTrigger;
    hideProgressMenu();
    trigger?.focus({ preventScroll: true });
  }
};
async function copyProgress(text) {
  const status = $("progressStatus");
  try {
    if (native) await native.postMessage({ op: "copyProgress", body: text });
    else await navigator.clipboard.writeText(text);
    status.textContent = "已复制进度正文";
  } catch {
    status.textContent = "复制失败，请选中文字手动复制。";
  }
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ""; }, 2000);
}
function loadProgress(records) {
  $("progressStatus").textContent = "";
  progressRows = records.map(original => ({ original, text: original.text, deleted: false }));
  $("progressCount").textContent = records.length;
  const rows = [...progressRows].sort((a, b) => b.original.at - a.original.at);
  $("history").replaceChildren(...rows.map(progressArticle));
}
function progressArticle(row) {
  const { original } = row;
  const article = document.createElement("article");
  function refresh() {
    $("progressCount").textContent = progressRows.filter(r => !r.deleted).length;
    draw();
    $("form").dispatchEvent(new Event("input"));
  }
  function draw() {
    article.oncontextmenu = null;
    if (row.deleted) {
      article.innerHTML = '<div class="removed-progress">已删除 · <button type="button" class="plain">撤销</button></div>';
      article.querySelector("button").onclick = () => {
        row.deleted = false;
        refresh();
      };
      return;
    }
    const changed = original.editedAt || original.text !== row.text;
    article.innerHTML = `<small><strong>${esc(original.source || "Agent")}</strong><time>${esc(date(original.at))}</time>${changed ? "<span>已编辑</span>" : ""}</small>
      <button type="button" class="progress-more plain" aria-label="进度操作" aria-expanded="false" aria-controls="progressMenu">···</button><div></div>`;
    const button = article.querySelector("button");
    article.lastElementChild.textContent = row.text;
    function action(key) {
      if (key === "copy") return copyProgress(row.text);
      if (key === "delete") {
        row.deleted = true;
        refresh();
        return;
      }
      article.oncontextmenu = null;
      button.hidden = true;
      const body = article.lastElementChild;
      body.innerHTML = '<textarea rows="3" aria-label="编辑进度"></textarea><div class="row"><button type="button" class="plain push">取消</button><button type="button" class="plain">完成</button></div>';
      const input = body.querySelector("textarea");
      const [cancel, finish] = body.querySelectorAll("button");
      const before = row.text;
      input.value = before;
      input.oninput = () => {
        row.text = input.value;
        input.setCustomValidity("");
      };
      cancel.onclick = () => {
        row.text = before;
        refresh();
      };
      input.onkeydown = event => {
        if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          cancel.click();
        }
      };
      finish.onclick = () => {
        if (input.value.trim()) refresh();
        else reportEmptyProgress(input);
      };
      input.focus();
    }
    button.onclick = () => openProgressMenu(button, action);
    article.oncontextmenu = event => {
      event.preventDefault();
      openProgressMenu(button, action, event);
    };
  }
  draw();
  return article;
}
function reportEmptyProgress(input) {
  showProgress(true);
  input.setCustomValidity("进度不能为空，请填写内容或取消编辑。");
  input.reportValidity();
  input.setCustomValidity("");
}

const progressText = $("progressText");
const splitter = $("paneSplitter");
const panes = splitter.parentElement;
const splitKey = "task-note.progress-width";
const defaultSplit = 36;
let splitWidth = defaultSplit;
try {
  const saved = Number(localStorage.getItem(splitKey));
  if (saved >= 26 && saved <= 60) splitWidth = saved;
} catch {}

function setSplit(percent, save = false) {
  const min = Math.max(26, Math.ceil(23000 / panes.clientWidth));
  const width = Math.min(60, Math.max(min, percent));
  panes.style.setProperty("--progress-width", width + "%");
  splitter.setAttribute("aria-valuemin", min);
  splitter.setAttribute("aria-valuenow", Math.round(width));
  if (save) {
    splitWidth = width;
    try { localStorage.setItem(splitKey, String(width)); } catch {}
  }
}
let splitDrag;
new ResizeObserver(() => {
  if (!splitDrag && splitter.offsetWidth) setSplit(splitWidth);
}).observe(panes);
splitter.onpointerdown = (event) => {
  if (event.button !== 0 || splitDrag) return;
  event.preventDefault();
  splitter.setPointerCapture(event.pointerId);
  splitDrag = {
    id: event.pointerId,
    start: event.clientX,
    width: $("progressSection").getBoundingClientRect().width,
  };
  splitter.classList.add("dragging");
};
function resizePanes(event) {
  if (event.pointerId !== splitDrag?.id) return;
  const width = splitDrag.width + event.clientX - splitDrag.start;
  const done = event.type === "pointerup";
  if (splitter.offsetWidth) setSplit(width * 100 / panes.clientWidth, done);
  if (done) endSplit();
}
function endSplit() {
  splitDrag = null;
  splitter.classList.remove("dragging");
  if (splitter.offsetWidth) setSplit(splitWidth);
}
splitter.onpointermove = splitter.onpointerup = resizePanes;
splitter.onlostpointercapture = splitter.onpointercancel = endSplit;
splitter.ondblclick = () => setSplit(defaultSplit, true);
splitter.onkeydown = (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  setSplit(Number(splitter.getAttribute("aria-valuenow")) + step, true);
};

function showProgress(open) {
  $("progressSection").hidden = !open;
  $("toggleProgress").setAttribute("aria-expanded", String(open));
  $("toggleProgress").querySelector("span").textContent = open ? "收起进度" : "展开进度";
}
$("toggleProgress").onclick = () => showProgress($("progressSection").hidden);
$("addProgress").onclick = () => {
  progressText.hidden = false;
  $("addProgress").hidden = true;
  $("addProgress").setAttribute("aria-expanded", "true");
  progressText.focus();
};

let initialDraft;
function dismissDialog(dialog) {
  if (
    dialog === $("editor") &&
    (busy || uploading ||
      (draft() !== initialDraft &&
        !confirm("还有未保存的修改。放弃修改并关闭吗？")))
  )
    return;
  dialog.close();
}
for (const dialog of document.querySelectorAll("dialog")) {
  const outside = (e) => {
    const rect = dialog.getBoundingClientRect();
    return (
      e.target === dialog &&
      (e.clientX < rect.left ||
        e.clientX >= rect.right ||
        e.clientY < rect.top ||
        e.clientY >= rect.bottom)
    );
  };
  let fromBackdrop = false;
  dialog.addEventListener("pointerdown", (e) => {
    fromBackdrop = e.button === 0 && outside(e);
  });
  dialog.addEventListener("click", (e) => {
    if (fromBackdrop && outside(e)) dismissDialog(dialog);
    fromBackdrop = false;
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    dismissDialog(dialog);
  });
}
async function openMarkdown(id) {
  try {
    await native.postMessage({ op: "openNote", id });
  } catch (e) {
    $("warn").textContent = e.message;
  }
}
function edit(x, parent) {
  const task = !!parent,
    d = $("editor");
  d.classList.toggle("task-editor", task);
  $("heading").textContent = (x ? "编辑" : "新建") + (task ? "任务" : "项目");
  if (task) {
    const context = document.createElement("span");
    context.textContent = parent.title;
    context.title = parent.title;
    $("heading").append(context);
  }
  $("name").value = x?.title || "";
  $("rank").value = x?.rank ?? medium;
  $("dueFields").hidden = !task;
  setDue(task ? x?.dueAt : null);
  $("note").value = x?.note || "";
  noteEditor?.reset($("note").value);
  imageStatus("imageStatus", "");
  $("formError").textContent = "";
  $("form").querySelector(".primary").disabled = false;
  $("remove").disabled = false;
  $("linkLabel").textContent = task ? "关联对话" : "关联项目";
  $("refs").replaceChildren();
  (x?.refs || []).forEach((r) => addRef(parent, r));
  showRefs(!task && !!x?.refs?.length);
  $("addRef").onclick = () => {
    const row = addRef(parent);
    showRefs(true);
    row.querySelector("select, input:not([hidden])").focus();
    updateButton();
  };
  showProgress(task || !!x?.progress?.length);
  loadProgress(x?.progress || []);
  progressText.value = "";
  progressText.hidden = true;
  $("addProgress").hidden = !task;
  $("addProgress").setAttribute("aria-expanded", "false");

  const completed = !task && x?.done
    ? x.tasks.filter(t => t.done).sort(order)
    : [];
  $("projectHistory").hidden = !completed.length;
  $("projectHistory").open = true;
  $("completedCount").textContent = "已完成任务 · " + completed.length;
  $("completedTasks").innerHTML = completed.map(t =>
    `<div class="row">${check(t)}<button type="button" class="plain" data-edit="${t.id}">${esc(t.title)}</button></div>`
  ).join("");
  $("dates").textContent = x
    ? "创建 " +
      date(x.created) +
      "　更新 " +
      date(x.updated || x.created) +
      (x.done ? "　完成 " + date(x.done) : "")
    : "";
  $("remove").hidden = !x;
  const list = task ? parent.tasks : data;
  $("remove").onclick = async () => {
    if (
      confirm(
        "删除「" +
          x.title +
          "」" +
          (x.tasks?.length ? "和其中的 " + x.tasks.length + " 个任务" : "") +
          "？可在设置的回收站中恢复，保留 10 天。",
      )
    ) {
      const ok = await commit("已移到回收站，保留 10 天", () => {
        trash = [
          {
            item: x,
            deleted: Date.now(),
            parent: task ? { id: parent.id, title: parent.title } : null,
          },
          ...trash,
        ];
        list.splice(list.indexOf(x), 1);
      });
      if (ok) d.close();
    }
  };
  initialDraft = draft();
  const md = $("openNote");
  md.hidden = !native;
  md.disabled = false;
  function updateButton() {
    md.textContent =
      x && draft() === initialDraft
        ? "打开 .md ↗"
        : "保存并打开 .md ↗";
  }
  updateButton();
  $("form").oninput = () => {
    updateButton();
    if (task) updateDueWarning(x);
  };
  $("dueControls").onchange = $("form").oninput;
  if (task) updateDueWarning(x);
  $("refs").onclick = () => queueMicrotask(updateButton);
  md.onclick = () => {
    if (busy) return;
    if (x && draft() === initialDraft) {
      d.close();
      openMarkdown(x.id);
    } else if ($("form").reportValidity()) save(true);
  };
  $("form").onsubmit = (e) => {
    e.preventDefault();
    save(false);
  };
  async function save(openAfter) {
    if (uploading) return;
    const blank = [...$("history").querySelectorAll("textarea")].find(input => !input.value.trim());
    if (blank) return reportEmptyProgress(blank);
    const name = $("name").value.trim();
    if (!name) {
      $("name").focus();
      return;
    }
    const dueAt = task ? selectedDue() : null;
    if (
      dueAt != null &&
      (!validDue(dueAt) || new Date(dueAt).getHours() !== +$("dueHour").value)
    ) {
      $("formError").textContent = "请选择有效的本地时间。";
      return;
    }
    $("search").value = "";
    const ok = await commit(
      x ? "修改已保存" : task ? "已添加任务" : "已添加项目",
      () => {
        const item = x || make(name, medium, task ? undefined : []);
        if (task) item.dueAt = dueAt;
        Object.assign(item, {
          title: name,
          rank: +$("rank").value,
          note: $("note").value,
          refs: refs(),
          updated: Date.now(),
        });
        item.progress = progressRows.filter(row => !row.deleted).map(({ original, text }) =>
          text === original.text ? original : { ...original, text, editedAt: item.updated }
        );
        const text = progressText.value.trim();
        if (task && text) {
          item.progress.push({ at: item.updated, source: "我", text });
        }
        if (!x) {
          list.push(item);
          if (parent) {
            parent.done = null;
            parent.updated = item.updated;
          }
        }
      },
    );
    if (!ok) return;
    d.close();
    const saved = x || list.at(-1);
    locate((parent || saved).id);
    if (openAfter) await openMarkdown(saved.id);
  }
  d.showModal();
  $("history").scrollTop = $("refs").scrollTop = d.querySelector(".fields").scrollTop = 0;
  $("name").focus();
}
$("board").onclick = $("completedTasks").onclick = async (e) => {
  const b = e.target.closest(
    "[data-check],[data-edit],[data-add],[data-box],[data-more],[data-past],[data-new]",
  );
  if (!b) return;
  if (busy) {
    e.preventDefault();
    return;
  }
  if (e.currentTarget === $("completedTasks")) {
    dismissDialog($("editor"));
    if ($("editor").open) {
      e.preventDefault();
      return;
    }
  }
  const a = b.dataset;
  if ("new" in a) return edit();
  if ("past" in a) {
    archived = !archived;
    return render();
  }
  if (a.box || a.more) {
    const { todo, done, count } = lanes.get(a.box || a.more);
    return showList(b, a.box ? done : todo.slice(count), !!a.box);
  }
  dismiss();
  const id = a.check || a.edit || a.add,
    p = data.find((p) => p.id === id || p.tasks.some((t) => t.id === id)),
    t = p.tasks.find((t) => t.id === id),
    x = t || p;
  if (a.add) return edit(null, p);
  if (a.edit) return edit(x, t ? p : null);
  if (!t && !p.done && p.tasks.some((t) => !t.done)) {
    b.checked = false;
    return notify("还有未完成的任务，请先处理后再完成项目。");
  }
  await commit(
    "「" + x.title.slice(0, 22) + "」" + (x.done ? "已恢复" : "已完成"),
    () => {
      x.updated = Date.now();
      x.done = x.done ? null : x.updated;
      if (t && !t.done && p.done) {
        p.done = null;
        p.updated = x.updated;
      }
    },
  );
  if (!p.done) locate(p.id);
};
const retention = 10 * 24 * 60 * 60 * 1000;
function retained(entry) {
  return Date.now() < entry.deleted + retention;
}
function purgeExpired() {
  if (busy || reading || $("editor").open || !writable) return;
  if (trash.some((entry) => !retained(entry)))
    commit(
      null,
      () => {
        trash = trash.filter(retained);
      },
      false,
    );
}
function renderBin() {
  const entries = trash.filter(retained);
  $("binCount").textContent = entries.length;
  if (!$("bin").open) return;
  $("binList").replaceChildren();
  if (!entries.length) $("binList").textContent = "回收站是空的";
  for (const entry of entries) {
    const { item, parent, deleted } = entry;
    const row = document.createElement("div");
    row.className = "row";
    const info = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = item.title;
    const detail = document.createElement("small");
    detail.textContent = parent
      ? "任务 · " + parent.title
      : "项目 · " + item.tasks.length + " 个任务";
    const time = document.createElement("small");
    time.textContent = "到期时间 " + date(deleted + retention);
    time.title = "删除时间 " + date(deleted);
    info.append(name, detail, time);
    const button = document.createElement("button");
    button.textContent = "恢复";
    button.setAttribute("aria-label", "恢复「" + item.title + "」");
    button.onclick = () => recover(entry);
    row.append(info, button);
    $("binList").append(row);
  }
}
async function recover(entry) {
  if (busy || !trash.includes(entry)) return;
  $("binError").textContent = "";
  if (!retained(entry)) {
    renderBin();
    return;
  }
  const { parent, item } = entry;
  let project = parent && data.find((p) => p.id === parent.id);
  if (
    parent &&
    !project &&
    trash.some((e) => !e.parent && e.item.id === parent.id && retained(e))
  ) {
    $("binError").textContent =
      "请先恢复项目「" + parent.title + "」，再恢复这个任务。";
    return;
  }
  // A backup may have brought back some of these IDs. Preserve both copies.
  const ids = new Set(data.flatMap((p) => [p.id, ...p.tasks.map((t) => t.id)]));
  const copy = structuredClone(item);
  let conflict = false;
  for (const x of [copy, ...(parent ? [] : copy.tasks)]) {
    if (ids.has(x.id)) {
      x.id = crypto.randomUUID();
      conflict = true;
    }
  }
  if (
    conflict &&
    !confirm("清单中已有相同标识的内容。要恢复为副本，保留两份吗？")
  )
    return;
  if (
    parent &&
    !project &&
    !confirm("原项目已不存在。新建「" + parent.title + "」来恢复任务吗？")
  )
    return;
  const ok = await commit("已恢复「" + item.title + "」", () => {
    if (parent) {
      if (!project) {
        project = make(parent.title, medium, []);
        if (!ids.has(parent.id)) project.id = parent.id;
        data.push(project);
      }
      project.tasks.push(copy);
      if (!copy.done) project.done = null;
    } else {
      project = copy;
      data.push(copy);
    }
    trash = trash.filter((e) => e !== entry);
  });
  if (!ok) {
    $("binError").textContent = $("warn").textContent;
    return;
  }
  $("bin").close();
  $("settings").close();
  $("search").value = "";
  if (project.done) archived = true;
  render();
  locate(project.id);
}
$("openBin").onclick = () => {
  $("binError").textContent = "";
  $("bin").showModal();
  renderBin();
};
$("closeBin").onclick = () => $("bin").close();
setInterval(() => {
  purgeExpired();
  if ($("bin").open) renderBin();
}, 60000);

const custom = new CSSStyleSheet();
document.adoptedStyleSheets = [custom];
let appearance = { theme: "", blur: 0, transparency: 0 };
let appliedCSS = "",
  scan = 0;
function paintEffects() {
  const { blur, transparency } = appearance;
  for (const key of ["blur", "transparency"]) {
    $(key).value = appearance[key];
    $(key).style.setProperty("--level", appearance[key] + "%");
    $(key + "Value").value = appearance[key] + "%";
  }
  // Keep a little tint for readability even at maximum transparency.
  const style = document.documentElement.style;
  style.setProperty(
    "--page-alpha",
    (100 - transparency * 0.88) * (1 - blur * 0.004) + "%",
  );
  style.setProperty(
    "--panel-alpha",
    100 - transparency * 0.55 - blur * 0.22 + "%",
  );
  style.setProperty(
    "--card-alpha",
    100 - transparency * 0.35 - blur * 0.15 + "%",
  );
  document.body.classList.toggle("effects", !!(blur || transparency));
}
function settingsError(e) {
  $("themeError").textContent = e.message;
}
async function saveAppearance() {
  if (!native) return;
  try {
    await native.postMessage({ op: "appearance", ...appearance });
  } catch (e) {
    settingsError(e);
  }
}
async function loadThemes(initial = false) {
  if (!native) return;
  const id = ++scan;
  try {
    const { names, css, saved } = await native.postMessage({
      op: "themes",
      theme: initial ? null : appearance.theme,
    });
    if (id !== scan) return;
    if (initial) {
      appearance = saved;
      paintEffects();
    }
    const select = $("theme");
    select.replaceChildren(
      new Option("默认", ""),
      ...names.map((n) => new Option(n, n)),
    );
    if (appearance.theme && !names.includes(appearance.theme)) {
      appearance.theme = "";
      saveAppearance();
    }
    select.value = appearance.theme;
    $("themeError").textContent =
      css === null ? "无法读取主题，请检查 theme.css。" : "";
    if ((css || "") !== appliedCSS) {
      document.body.classList.add("changing-theme");
      custom.replaceSync(css || "");
      drawSchedule();
      appliedCSS = css || "";
      fitLanes();
      void document.body.offsetWidth;
      document.body.classList.remove("changing-theme");
    }
  } catch (e) {
    settingsError(e);
  }
}
const categories = $("settings").querySelectorAll("nav [aria-controls]");
for (const button of categories) {
  button.onclick = () => {
    for (const tab of categories) {
      tab.setAttribute("aria-pressed", String(tab === button));
      $(tab.getAttribute("aria-controls")).hidden = tab !== button;
    }
    $("categoryTitle").textContent = button.textContent.trim();
    $("settingsPreview").hidden = $("tasks").hidden && $("appearance").hidden;
    $("settings").querySelector(".settings-scroll").scrollTop = 0;
  };
}
$("settingsButton").onclick = () => {
  renderBin();
  $("settings").showModal();
  loadThemes();
};
$("closeSettings").onclick = () => $("settings").close();
$("folder").onclick = () =>
  native.postMessage({ op: "folder" }).catch(settingsError);
$("theme").onchange = async () => {
  appearance.theme = $("theme").value;
  await loadThemes();
  saveAppearance();
};
let effectFrame;
for (const key of ["blur", "transparency"]) {
  $(key).oninput = () => {
    appearance[key] = $(key).valueAsNumber;
    paintEffects();
    if (!effectFrame)
      effectFrame = requestAnimationFrame(() => {
        effectFrame = 0;
        saveAppearance();
      });
  };
  $(key).onchange = saveAppearance;
}
if (native) {
  $("settingsButton").disabled = true;
  loadThemes(true).finally(() => {
    $("settingsButton").disabled = false;
    window.addEventListener("focus", () => loadThemes());
  });
} else {
  $("folder").hidden = $("themeHint").previousElementSibling.hidden = true;
}
$("create").onclick = () => edit();
$("closeEditor").onclick = () => dismissDialog($("editor"));
$("search").oninput = render;
$("restore").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  $("settings").close();
  try {
    const imported = normalize(JSON.parse(await file.text()));
    if (data.length && !confirm("用备份替换当前清单？请先导出需要保留的数据。"))
      return;
    await commit("已导入备份", () => {
      data = imported;
    });
  } catch (e) {
    notify("导入失败 " + e.message);
  }
};
$("backup").onclick = async () => {
  $("settings").close();
  if (native) {
    try {
      await native.postMessage({
        op: "export",
        body: JSON.stringify(data, null, 2),
      });
    } catch (e) {
      notify(e.message);
    }
    return;
  }

  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  a.download = "task-note-" + Date.now() + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
if (!writable)
  $("warn").textContent = "无法读取本地数据，当前修改只能临时保留。";
if (native) {
  $("create").disabled = true;
  $("backup").disabled = true;
  $("restore").disabled = true;
  refresh();
  setInterval(refresh, 1600);
  $("editor").onclose = refresh;
  window.addEventListener("focus", refresh);
} else render();
