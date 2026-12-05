import { createOperation, request as apiRequest } from "./api.mjs";
import { clusterGlyph, icon, pathIcon } from "./components.mjs";
import { PRESET_ICON, displayName, unitDisplayName } from "./hierarchy.mjs";
import {
  FRAME_HEAD,
  CELL_W,
  LABEL_TEXT_WIDTH,
  canvasDetail,
  canvasRoutePoint,
  edgeEndpoints,
  fitLabel,
  frameHolds,
  groupKeyForUnit,
  hitNode,
  layoutClusters,
  marqueeIds,
  placeUnits,
  scopeCollapsed,
  toScreen,
  toWorld,
} from "./map-geometry.mjs";
import { isAfterCursor } from "./state.mjs";
import { clusterCamera, interpolateCamera } from './cluster-geometry.mjs';
import { buildCanvasModel, canvasBoxes, canvasSnapshot, createCanvasActivity, liveCanvasActivity, recordCanvasActivity } from './canvas-model.mjs';
import { createCanvasController, placeSelectionBar } from './canvas-controller.mjs';
import { clampCanvasZoom } from './map-geometry.mjs';
import { routeAll } from './router.mjs';
import { loadResource } from './state.mjs';
import { text, unitContext } from './i18n.mjs';
import { clientLabel } from './clusters.mjs';
import { machineAway, notAnsweringText, runsOnText } from './devices-view.mjs';
import { roleLabel, startText } from './start-copy.mjs';
import { liveRowText } from './session-copy.mjs';
import { roomBoxes } from './canvas-rooms.mjs';

export const NODE_RADIUS = 28;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// The width of a name in the size the Map draws it at a scale of one, so a name is shortened the same way at every zoom.
function labelMeasure(map, document, host) {
  if (map.measureLabel) return map.measureLabel;
  let context = null;
  try { context = document.createElement("canvas").getContext?.("2d") ?? null; } catch { context = null; }
  if (context) {
    const family = document.defaultView?.getComputedStyle?.(host)?.fontFamily;
    context.font = `700 11.5px ${family || "sans-serif"}`;
    map.measureLabel = (text) => context.measureText(text).width;
  } else map.measureLabel = (text) => text.length * 6.6;
  return map.measureLabel;
}

function layoutRecord(saved) {
  if (saved?.layout) return { layout: saved.layout, revision: saved.revision ?? null };
  return { layout: saved ?? { nodes: {}, groups: {} }, revision: null };
}

// Below these scales a name, a badge or a mark would be smaller than it can be read, so it is not drawn.
const LABEL_ZOOM = 0.4, DETAIL_ZOOM = 0.3, GLYPH_ZOOM = 0.5;
const QUIET_RETRIES = [900, 2500];
const ARRIVE_MS = 700;

// The size a cluster's name is drawn at, [at a scale of one, smallest, largest]: a folded or empty cluster is a chip, an open one a title.
const NAME_SIZE = { chip: [11.5, 6.5, 13], title: [12.5, 7, 20] };

// The glyph, the name, the count and the button of a cluster are all drawn at the scale of the name's own text, and the box is the
// sum of them, so a name is never cut. Zoomed out past the smallest readable text the box grows past its frame instead.
export function nameFit(zone, text, zoom, measure) {
  const [base, low, high] = zone.compact ? NAME_SIZE.chip : NAME_SIZE.title;
  const font = clamp(base * zoom, low, high), scale = font / base;
  const padX = (zone.compact ? 4 : 8) * scale, padY = zone.compact ? 0 : 2 * scale;
  const glyph = zoom < GLYPH_ZOOM ? 0 : 12 * scale, gap = glyph ? 5 * scale : 0;
  // The canvas measures at 11.5 px; the name is drawn at `font`.
  const caption = padX * 2 + glyph + gap + Math.ceil(measure(text) * font / 11.5) + 1;
  const fit = { font, scale, padX, padY, glyph, gap, caption, width: zone.bounds.w * zoom, maxWidth: Math.max(24, zone.bounds.w * zoom - (zone.compact ? 6 : 20) * zoom) };
  if (!zone.compact) return { ...fit, maxWidth: Math.max(fit.maxWidth, caption) };
  if (!zone.collapsed) return { ...fit, width: Math.max(fit.width, caption + 6 * zoom) };
  // The count and the button are drawn from LABEL_ZOOM up.
  const near = zoom >= LABEL_ZOOM && zone.count > 0;
  const badge = near ? { font: 11 * scale, pad: 6 * scale, width: Math.ceil(measure(String(zone.count)) * 11 / 11.5 * scale) + 12 * scale } : null;
  const side = zoom >= LABEL_ZOOM ? 22 * scale : 0;
  const parts = [caption, badge?.width ?? 0, side].filter(Boolean), chipGap = 4 * scale, chipPad = 4 * scale;
  return { ...fit, badge, side, chipGap, chipPad, width: Math.max(fit.width, parts.reduce((sum, part) => sum + part, 0) + chipGap * (parts.length - 1) + chipPad * 2) };
}

// The computer an agent's card runs on when it is not this one, and whether that computer stopped answering (B21e).
function cardPlace(map, card) {
  const store = map.store, unit = store?.indexes?.units?.get?.(card.id), machine = unit?.machine ?? card.machine ?? null;
  const here = store?.settings?.service?.machine ?? store?.view?.mind?.machine ?? null;
  if (!machine || !here || machine === here) return null;
  return { machine, away: Boolean(machineAway(store?.view?.machines ?? [], machine)) };
}

export function createMap({ units = [], groups = [], saved = { nodes: {}, groups: {} }, api = null, store = null, snapshot = null } = {}) {
  const input = store ? canvasSnapshot(store) : snapshot;
  if (input) { units = input.units ?? []; saved = { layout: input.layout ?? saved.layout ?? saved, revision: input.layoutRevision ?? saved.revision ?? null }; }
  const wrapped = layoutRecord(saved);
  const layout = structuredClone(wrapped.layout ?? { nodes: {}, groups: {} });
  layout.nodes ??= {}; layout.groups ??= {};
  const placed = input ? { positions: buildCanvasModel(input, { layout }).positions, origins: {} }
    : placeUnits(units.filter(unit => unit.role !== 'master' && !unit.removed), layout, groups);
  return {
    api,
    store,
    canvasInput: input,
    canvasActivity: createCanvasActivity(),
    units,
    groups,
    selectedGroupId: null,
    saved: layout,
    positions: placed.positions,
    origins: placed.origins,
    view: { x: 0, y: 0, zoom: 1 },
    selection: new Set(),
    focusId: null,
    gesture: null,
    radius: NODE_RADIUS,
    inspectorId: null,
    pendingConnect: null,
    pendingMessage: null,
    centered: null,
    host: null,
    document: null,
    revision: wrapped.revision ?? null,
    authoritative: { layout: structuredClone(layout), revision: wrapped.revision ?? null },
    pending: new Map(),
    pendingGroups: new Map(),
    quietRetries: 0,
    retryDelays: QUIET_RETRIES,
    editGeneration: 0,
    inFlight: null,
    layoutObservationGeneration: 0,
    layoutConflict: null,
    retryOperation: null,
    layoutCursor: null,
    serviceId: null,
    refreshTicket: 0,
    refreshing: false,
    layoutBuffer: [],
    persist: false,
  };
}

export function adoptInitialLayout(map, saved) {
  if (!map || map.authoritative?.revision != null || map.pending.size || map.inFlight) return false;
  const wrapped = layoutRecord(saved);
  if (wrapped.revision == null) return false;
  const layout = structuredClone(wrapped.layout ?? { nodes: {}, groups: {} });
  layout.nodes ??= {}; layout.groups ??= {};
  const placed = map.canvasInput ? { positions: buildCanvasModel(map.canvasInput, { layout }).positions, origins: {} }
    : placeUnits(map.units.filter(unit => unit.role !== 'master' && !unit.removed), layout, map.groups);
  map.saved = layout;
  map.positions = placed.positions;
  map.origins = placed.origins;
  map.revision = wrapped.revision;
  map.authoritative = { layout: structuredClone(layout), revision: wrapped.revision };
  // The saved places arrive after the first fit when the page opens: while the view is still the fitted one, it is fitted again.
  if (map.autoFit) map.refit = true;
  return true;
}

export function renderMap(document, host, map, labels = {}) {
  map.document = document;
  map.host = host;
  if (map.store || map.canvasInput) return renderCanvas(document, host, map, labels);
  const rect = hostRect(host);
  const nodes = visibleNodes(map);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "map-edges");
  if (map.gesture?.kind === "marquee" && map.gesture.dragging) {
    const { start, current } = map.gesture;
    const from = toScreen({ x: Math.min(start.x, current.x), y: Math.min(start.y, current.y) }, rect, map.view);
    const box = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const [key, value] of Object.entries({ x: from.x - rect.left, y: from.y - rect.top, width: Math.abs(start.x - current.x) * map.view.zoom, height: Math.abs(start.y - current.y) * map.view.zoom })) box.setAttribute(key, String(value));
    box.setAttribute("class", "map-marquee");
    svg.append(box);
  }
  const zones = personalZones(map);
  const zoom = map.view.zoom;
  // The hexagonal ground moves and scales with the camera, so the graph reads as lying on it.
  host.style?.setProperty?.("--map-grid-size", `${HEX_W * zoom}px ${HEX_H * zoom}px`);
  host.style?.setProperty?.("--map-grid-position", `${map.view.x}px ${map.view.y}px`);
  const measure = labelMeasure(map, document, host);
  // A folded cluster says its count in the badge, so its title carries none.
  const titleOf = (zone) => displayName(zone.group.title) + (zone.count && !zone.collapsed ? `, ${zone.count}` : '');
  const fits = new Map(zones.map((zone) => [zone.group.id, nameFit(zone, titleOf(zone), zoom, measure)]));
  const frameBoxes = new Map();
  // The rows picked in the Hierarchy are marked here by the same ids: an agent's id, or cluster:<id>.
  const picked = (id) => map.picked?.has(id) === true;
  for (const zone of zones) {
    const screen = toScreen(zone.bounds, rect, map.view);
    const box = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    for (const [key, value] of Object.entries({ x: screen.x - rect.left, y: screen.y - rect.top, width: fits.get(zone.group.id).width, height: zone.bounds.h * map.view.zoom })) box.setAttribute(key, String(value));
    box.setAttribute("class", `map-personal-zone map-cluster-frame${zone.compact ? ' is-mini' : ''}${zone.folder ? ' is-folder' : ''}${map.selectedGroupId === zone.group.id ? " is-selected" : ""}${picked(`cluster:${zone.group.id}`) ? " is-picked" : ""}`);
    box.setAttribute("data-group-zone", zone.group.id);
    frameBoxes.set(zone.group.id, box);
    svg.append(box);
  }
  for (const outline of outlines(map, nodes)) {
    const screen = toScreen(outline, rect, map.view);
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", String(screen.x - rect.left));
    circle.setAttribute("cy", String(screen.y - rect.top));
    circle.setAttribute("r", String(outline.radius * map.view.zoom));
    circle.setAttribute("class", "map-outline");
    svg.append(circle);
  }
  // While a connection is dragged the line follows the pointer; over a valid unit it ends on that unit.
  if (map.pendingConnect?.source && (map.pendingConnect.target || map.pendingConnect.point)) {
    const source = nodes.find((node) => node.id === map.pendingConnect.source);
    const target = nodes.find((node) => node.id === map.pendingConnect.target);
    if (source && (target || map.pendingConnect.point)) {
      const edge = edgeEndpoints(source, target ?? { ...map.pendingConnect.point, radius: 0 });
      const start = toScreen({ x: edge.x1, y: edge.y1 }, rect, map.view);
      const end = toScreen({ x: edge.x2, y: edge.y2 }, rect, map.view);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      for (const [key, value] of Object.entries({ x1: start.x - rect.left, y1: start.y - rect.top, x2: end.x - rect.left, y2: end.y - rect.top })) line.setAttribute(key, String(value));
      line.setAttribute("class", `map-edge map-pending-edge${target ? " is-locked" : ""}`);
      line.setAttribute("data-pending-edge", `${source.id}:${target?.id ?? ""}`);
      svg.append(line);
    }
  }
  for (const edge of edges(map, nodes)) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    const start = toScreen({ x: edge.x1, y: edge.y1 }, rect, map.view);
    const end = toScreen({ x: edge.x2, y: edge.y2 }, rect, map.view);
    line.setAttribute("x1", String(start.x - rect.left));
    line.setAttribute("y1", String(start.y - rect.top));
    line.setAttribute("x2", String(end.x - rect.left));
    line.setAttribute("y2", String(end.y - rect.top));
    line.setAttribute("class", "map-edge");
    line.setAttribute("data-edge", `${edge.source}:${edge.target}`);
    svg.append(line);
  }
  const shorten = (text) => fitLabel(text, LABEL_TEXT_WIDTH, measure);
  const layer = document.createElement("div");
  layer.className = "map-nodes";
  layer.setAttribute("data-detail", zoom < DETAIL_ZOOM ? "far" : zoom < LABEL_ZOOM ? "mid" : "near");
  for (const zone of zones) {
    const screen = toScreen(zone.bounds, rect, map.view);
    const fit = fits.get(zone.group.id);
    const label = document.createElement("button");
    label.type = "button";
    label.className = `map-group-label${zone.compact ? ' is-mini' : ''}`;
    label.setAttribute("data-group-id", zone.group.id);
    label.setAttribute("aria-pressed", String(map.selectedGroupId === zone.group.id));
    // A folded cluster is a chip: the title, how much it holds, and the button that unfolds it, in one row that cannot overlap itself.
    const chip = zone.collapsed ? document.createElement("div") : null;
    if (chip) {
      chip.className = "map-chip";
      chip.style.left = `${screen.x - rect.left}px`;
      chip.style.top = `${screen.y - rect.top}px`;
      chip.style.width = `${fit.width}px`;
      chip.style.height = `${zone.bounds.h * zoom}px`;
      chip.style.gap = `${fit.chipGap}px`;
      chip.style.paddingLeft = chip.style.paddingRight = `${fit.chipPad}px`;
    } else {
      // The title sits in the frame's own header, so it scales with the frame and never reaches into a neighbour.
      label.style.left = `${screen.x - rect.left + (zone.compact ? 3 : 10) * zoom}px`;
      label.style.top = `${screen.y - rect.top}px`;
      label.style.height = `${(zone.compact ? zone.bounds.h : FRAME_HEAD) * zoom}px`;
      label.style.maxWidth = `${zone.compact ? Math.max(24, fit.width - 6 * zoom) : fit.maxWidth}px`;
    }
    label.style.fontSize = `${fit.font}px`;
    // A picked cluster shows a tick where its glyph would be.
    const folder = icon(document, picked(`cluster:${zone.group.id}`) ? "check" : clusterGlyph(zone.folder ? "folder" : zone.group.link?.kind));
    if (fit.glyph) folder.style.width = folder.style.height = `${fit.glyph}px`;
    else folder.style.display = "none";
    const title = document.createElement("span");
    title.textContent = titleOf(zone);
    const caption = document.createElement("span");
    caption.className = "map-group-caption";
    caption.style.gap = `${fit.gap}px`;
    caption.style.padding = `${fit.padY}px ${fit.padX}px`;
    caption.append(folder, title);
    label.append(caption);
    label.setAttribute("aria-label", displayName(zone.group.title));
    label.addEventListener('click', () => {
      if (map.dragEndedAt && Date.now() - map.dragEndedAt < 250) return;
      const now = Date.now(), double = map.lastClusterClick?.id === zone.group.id && now - map.lastClusterClick.at < 500;
      map.lastClusterClick = double ? null : { id: zone.group.id, at: now };
      if (double) map.onOpenCluster?.(zone.group.id);
      selectPersonalGroup(map, zone.group.id);
      if (double) flyToCluster(map, zone.group.id);
    });
    label.addEventListener('dblclick', event => { event?.stopPropagation?.(); flyToCluster(map, zone.group.id); });
    // The frame lights up with its title, so it is clear which cluster a drag or a click will act on.
    const frameBox = frameBoxes.get(zone.group.id);
    for (const [type, on] of [['pointerenter', true], ['pointerleave', false], ['focus', true], ['blur', false]]) label.addEventListener(type, () => frameBox?.classList?.toggle?.('is-hover', on));
    if (!chip) {
      layer.append(label);
      continue;
    }
    chip.append(label);
    if (zone.count) {
      const badge = document.createElement("span");
      badge.className = "map-group-badge";
      badge.textContent = String(zone.count);
      badge.style.fontSize = `${11 * fit.scale}px`;
      badge.style.padding = `${fit.scale}px ${6 * fit.scale}px`;
      chip.append(badge);
    }
    const side = 22 * fit.scale;
    const expand = document.createElement("button");
    expand.type = "button";
    expand.className = "map-chip-expand";
    expand.setAttribute("data-action", "expand-cluster");
    const expandName = labels.expand?.(displayName(zone.group.title)) ?? `Expand ${displayName(zone.group.title)}`;
    expand.setAttribute("aria-label", expandName);
    expand.title = expandName;
    expand.style.width = expand.style.height = `${side}px`;
    const plus = icon(document, "plus");
    plus.style.width = plus.style.height = `${12 * fit.scale}px`;
    expand.append(plus);
    expand.addEventListener("click", () => toggleCollapsed(map, zone.group.id));
    // A double click on the button is not a double click on the cluster behind it.
    expand.addEventListener("dblclick", (event) => event?.stopPropagation?.());
    chip.append(expand);
    layer.append(chip);
  }
  for (const node of nodes) {
    const screen = toScreen(node, rect, map.view);
    const size = node.radius * 2 * zoom;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.unitId = node.id;
    button.setAttribute("data-unit-id", node.id);
    button.style.left = `${screen.x - rect.left}px`;
    button.style.top = `${screen.y - rect.top}px`;
    button.style.width = button.style.height = `${size}px`;
    const lift = liftAmount(map, node.id);
    if (lift > 0) {
      button.style.transform = `scale(${1 - LIFT_SHRINK * lift})`;
      button.style.opacity = String(1 - LIFT_FADE * lift);
    }
    button.style.marginLeft = button.style.marginTop = `${-size / 2}px`;
    button.setAttribute("aria-label", node.label);
    const selected = map.selection.has(node.id);
    const connecting = map.pendingConnect;
    button.className = ["map-node", node.person ? "is-person" : "", node.overseer ? "is-overseer" : "", node.lead ? "is-lead" : "", selected ? "is-selected" : "", picked(node.id) ? "is-picked" : "", liftAmount(map, node.id) > 0 ? "is-lifted" : "",
      connecting?.source === node.id ? "is-connecting" : "", connecting?.target === node.id ? "is-drop-target" : "", connecting?.invalid === node.id ? "is-drop-invalid" : ""].filter(Boolean).join(" ");
    button.setAttribute("aria-pressed", String(selected));
    button.setAttribute("data-role", node.role);
    // A role the icon does not tell apart is named in the tooltip.
    const roleText = labels.roleName?.(node);
    const shown = node.alias ? [shorten(node.alias), shorten(node.original)] : [shorten(node.label)];
    // A name that was shortened is given in full in the tooltip.
    const cut = node.alias ? shown[0] !== node.alias || shown[1] !== node.original : shown[0] !== node.label;
    const tip = [cut ? node.label : "", roleText].filter(Boolean).join(", ");
    if (tip) button.setAttribute("title", tip);
    button.setAttribute("data-ring", node.overseer ? "overseer" : node.lead ? "lead" : node.person ? "person" : "unit");
    if (selected) button.setAttribute("data-selected", "true");
    const mark = icon(document, roleIcon(node.role));
    mark.setAttribute("data-role-icon", roleIcon(node.role));
    mark.style.width = mark.style.height = `${(node.overseer || node.lead ? 22 : 18) * zoom}px`;
    const marker = document.createElement("i");
    marker.className = "map-status";
    marker.setAttribute("data-status", node.status);
    marker.setAttribute("role", "img");
    marker.setAttribute("aria-label", markerLabel(labels, node.status));
    marker.style.width = marker.style.height = `${clamp(11 * zoom, 5, 18)}px`;
    marker.style.borderWidth = `${clamp(2 * zoom, 1, 3)}px`;
    const name = document.createElement("span");
    name.className = "map-label";
    name.setAttribute("data-map-label", node.label);
    // Each name has its own cell's width and ends in an ellipsis only past it.
    name.style.maxWidth = `${(CELL_W - 12) * zoom}px`;
    name.style.fontSize = `${clamp(11.5 * zoom, 8, 30)}px`;
    name.style.top = `calc(100% + ${Math.max(2, 6 * zoom)}px)`;
    if (node.alias) {
      const alias = document.createElement("strong");
      alias.className = "unit-alias";
      alias.textContent = shown[0];
      const original = document.createElement("small");
      original.className = "unit-original";
      original.textContent = shown[1];
      name.append(alias, original);
    } else name.textContent = shown[0];
    button.append(mark, marker, name);
    const unread = map.units.find(unit => unit.id === node.id)?.unread;
    if (unread > 0) {
      const badge = document.createElement('span'); badge.className = 'map-unread';
      badge.textContent = String(unread); badge.setAttribute('aria-label', map.labels?.unread?.(unread) ?? String(unread));
      badge.style.fontSize = `${clamp(11 * zoom, 8, 16)}px`;
      badge.style.minWidth = `${clamp(20 * zoom, 12, 28)}px`;
      badge.style.padding = `1px ${clamp(7 * zoom, 3, 9)}px`;
      badge.style.right = badge.style.top = `${-clamp(10 * zoom, 4, 14)}px`;
      button.append(badge);
    }
    layer.append(button);
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "map-handle";
    handle.dataset.unitId = node.id;
    handle.dataset.handle = "connect";
    handle.setAttribute("data-unit-id", node.id);
    handle.setAttribute("data-handle", "connect");
    handle.setAttribute("aria-label", `${labels.connect ?? "Connect"} ${node.label}`);
    handle.style.left = `${screen.x - rect.left + node.radius * zoom + 20}px`;
    handle.style.top = `${screen.y - rect.top}px`;
    layer.append(handle);
  }
  const actions = document.createElement("div");
  actions.className = "map-actions";
  // Zoom controls as the board draws them: plus, minus, Fit and the current scale, which returns to 100%.
  const zoomGroup = document.createElement("div");
  zoomGroup.className = "map-zoom";
  zoomGroup.setAttribute("role", "group");
  zoomGroup.setAttribute("aria-label", labels.zoom ?? "Zoom");
  const center = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  const scale = Math.round((map.view?.zoom ?? 1) * 100);
  for (const [action, label, glyph, text, choose] of [
    ['zoom-in', labels.zoomIn ?? 'Zoom in', 'plus', null, () => { wheelZoom(map, { ...center, deltaY: -1 }, rect); refresh(map); }],
    ['zoom-out', labels.zoomOut ?? 'Zoom out', 'minus', null, () => { wheelZoom(map, { ...center, deltaY: 1 }, rect); refresh(map); }],
    // The stage can be resized after the Map was drawn, so Fit reads its size when it is clicked.
    ['fit-map', labels.fit ?? 'Fit', null, labels.fit ?? 'Fit', () => fitMap(map, hostRect(host))],
    ['zoom-reset', labels.zoomReset ?? 'Back to 100%', null, `${scale}%`, () => { resetZoom(map, center, rect); refresh(map); }],
    ['map-help', labels.help ?? 'Map controls', null, '?', () => setHelp(map, !map.helpOpen)],
  ]) {
    const control = document.createElement('button'); control.type = 'button'; control.className = 'map-zoom-button';
    control.setAttribute('data-action', action); control.setAttribute('aria-label', label); control.title = label;
    if (action === 'map-help') { control.setAttribute('aria-expanded', String(Boolean(map.helpOpen))); control.setAttribute('aria-controls', 'map-help'); }
    if (glyph) control.append(icon(document, glyph)); else control.textContent = text;
    control.addEventListener('click', choose); zoomGroup.append(control);
    if (action === 'map-help') map.helpButton = control;
  }
  // What the pointer does on the Map is said on request, not in a line that is always there.
  const help = document.createElement('div');
  help.className = 'map-help'; help.id = 'map-help'; help.hidden = !map.helpOpen;
  help.setAttribute('role', 'note'); help.setAttribute('data-map-help', 'true');
  help.textContent = labels.drag ?? '';
  map.helpNote = help;
  if (map.selection.size > 1) {
    const message = document.createElement("button");
    message.type = "button";
    message.className = "map-action";
    message.dataset.action = "message-group";
    message.setAttribute("data-action", "message-group");
    message.textContent = labels.messageGroup ?? "Message group";
    message.addEventListener("click", () => requestGroupMessage(map));
    const connect = document.createElement("button");
    connect.type = "button";
    connect.className = "map-action";
    connect.dataset.action = "connect";
    connect.setAttribute("data-action", "connect");
    connect.textContent = labels.connect ?? "Connect";
    connect.addEventListener("click", () => requestConnect(map));
    actions.append(message, connect);
  }
  const focused = (map.groups ?? []).find(group => group.id === map.focusedFolder);
  const insideCount = focused ? (map.groups ?? []).filter(group => group.parentId === focused.id).length : 0;
  // The hint and the save notice each have their own slot in one row, so they can never be drawn over each other.
  const top = document.createElement('div'); top.className = 'map-top';
  if (focused && labels.inside) {
    const hint = document.createElement('p'); hint.className = 'map-hint';
    hint.textContent = labels.inside(displayName(focused.title), insideCount);
    top.append(hint);
  }
  if (map.persistState === "saving" || map.persistState === "error") {
    const status = document.createElement("p");
    status.className = "map-save";
    status.setAttribute("data-layout-state", map.persistState);
    status.setAttribute("aria-busy", map.persistState === "saving" ? "true" : "false");
    const message = document.createElement("span");
    message.textContent = map.persistState === "saving" ? (labels.savingLayout ?? "Saving the map.") : (labels.layoutError ?? "The map was not saved.");
    status.append(message);
    if (map.persistState === "error") {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn";
      retry.setAttribute("data-action", "retry-layout");
      retry.textContent = labels.retry ?? "Retry";
      retry.addEventListener("click", () => map.onRetryLayout?.());
      status.append(retry);
    }
    top.append(status);
  }
  host.replaceChildren(svg, layer, actions, zoomGroup, help, top);
  bindMap(host, map);
  return nodes.map((node) => node.id);
}

function panGesture(map, event, rect) {
  return {
    kind: "pan",
    pointerId: event.pointerId,
    rect,
    originClient: { x: event.clientX, y: event.clientY },
    originView: { x: map.view.x, y: map.view.y, zoom: map.view.zoom },
    dragging: false,
  };
}

function focusedUnitId(event) {
  const node = event.target?.closest?.("[data-unit-id]") ?? event.target;
  return node?.getAttribute?.("data-unit-id") ?? node?.dataset?.unitId ?? null;
}

// Capturing the pointer keeps a drag alive outside the Map. It can fail for a pointer that is already up, and a failure must not end the gesture.
function capturePointer(event) {
  try { event.currentTarget?.setPointerCapture?.(event.pointerId); } catch { /* the gesture goes on without capture */ }
}

function clusterGesture(map, id, event, rect, world, fromLabel) {
  return {
    kind: "cluster",
    id,
    fromLabel,
    pointerId: event.pointerId,
    rect,
    start: world,
    originClient: { x: event.clientX, y: event.clientY },
    dragging: false,
  };
}

export function pointerDown(map, event) {
  map.flight = null;
  // The right button only opens the context menu.
  if (event.button === 2) return;
  if (event.target?.closest?.("[data-action], [data-map-help]") || event.target?.closest?.("input")) return;
  const rect = event.rect ?? hostRect(map.host);
  const world = toWorld({ x: event.clientX, y: event.clientY }, rect, map.view);
  // A cluster's title is its handle: dragging it moves the cluster. The pointer is captured once the drag starts, so a plain click still reaches the title.
  const titleId = event.target?.closest?.("[data-group-id]")?.getAttribute?.("data-group-id");
  if (titleId) {
    map.gesture = clusterGesture(map, titleId, event, rect, world, true);
    return;
  }
  const target = readTarget(event);
  capturePointer(event);
  if (event.button === 1 || event.altKey) {
    map.gesture = panGesture(map, event, rect);
    return;
  }
  if (target.handle === "connect" && target.unitId) {
    map.gesture = {
      kind: "connect",
      source: target.unitId,
      pointerId: event.pointerId,
      pointerType: event.pointerType ?? "mouse",
      rect,
      originClient: { x: event.clientX, y: event.clientY },
      moved: false,
    };
    map.pendingConnect = { source: target.unitId, target: null, point: world };
    return;
  }
  const node = target.unitId ? nodeById(map, target.unitId) : hitNode(world, paintNodes(map), map.view.zoom);
  if (!node) {
    const header = event.shiftKey ? null : hitClusterHeader(map, world);
    if (header) {
      map.gesture = clusterGesture(map, header.id, event, rect, world, false);
      return;
    }
    if (!event.shiftKey) {
      map.gesture = panGesture(map, event, rect);
      map.gesture.groupId = hitPersonalGroup(map, world)?.id ?? null;
      return;
    }
    map.gesture = {
      kind: "marquee",
      start: world,
      current: world,
      originClient: { x: event.clientX, y: event.clientY },
      dragging: false,
      shift: Boolean(event.shiftKey),
      pointerId: event.pointerId,
      rect,
      previous: new Set(map.selection),
      groupId: hitPersonalGroup(map, world)?.id ?? null,
    };
    return;
  }
  const ids = map.selection.has(node.id) ? [...map.selection] : [node.id];
  const baselines = {};
  for (const id of ids) baselines[id] = { ...map.positions[id] };
  map.gesture = {
    kind: "move",
    id: node.id,
    ids,
    baselines,
    start: world,
    originClient: { x: event.clientX, y: event.clientY },
    dragging: false,
    shift: Boolean(event.shiftKey),
    pointerId: event.pointerId,
    rect,
  };
}

export function pointerMove(map, event) {
  const gesture = map.gesture;
  if (!gesture) return;
  if (gesture.kind !== "connect") {
    const distance = Math.hypot(event.clientX - gesture.originClient.x, event.clientY - gesture.originClient.y);
    if (!gesture.dragging && distance < 4) return;
    if (!gesture.dragging && gesture.kind === "move") liftNodes(map, gesture.ids);
    if (!gesture.dragging && gesture.kind === "cluster") liftNodes(map, clusterSubtree(map, gesture.id));
    gesture.dragging = true;
    // A view the person has moved, or a graph they have rearranged, is no longer the fitted one.
    if (gesture.kind === "pan" || gesture.kind === "cluster" || gesture.kind === "move") map.autoFit = false;
  }
  if (gesture.kind === "pan") {
    map.view.x = gesture.originView.x + (event.clientX - gesture.originClient.x);
    map.view.y = gesture.originView.y + (event.clientY - gesture.originClient.y);
    return;
  }
  const world = toWorld({ x: event.clientX, y: event.clientY }, gesture.rect, map.view);
  if (gesture.kind === "cluster") {
    if (gesture.fromLabel && !gesture.captured) {
      gesture.captured = true;
      capturePointer(event);
    }
    map.drag ??= { id: gesture.id, ids: clusterSubtree(map, gesture.id), dx: 0, dy: 0 };
    map.drag.dx = world.x - gesture.start.x;
    map.drag.dy = world.y - gesture.start.y;
    return;
  }
  if (gesture.kind === "marquee") {
    gesture.current = world;
    return;
  }
  if (gesture.kind === "connect") {
    if (Math.hypot(event.clientX - gesture.originClient.x, event.clientY - gesture.originClient.y) >= 6) gesture.moved = true;
    map.pendingConnect = connectionAt(map, gesture, world);
    return;
  }
  const delta = { x: world.x - gesture.start.x, y: world.y - gesture.start.y };
  for (const id of gesture.ids) {
    map.positions[id] = {
      x: gesture.baselines[id].x + delta.x,
      y: gesture.baselines[id].y + delta.y,
    };
  }
}

export function pointerUp(map, event) {
  const gesture = map.gesture;
  if (!gesture) return;
  if (gesture.kind === "pan") {
    if (!gesture.dragging && gesture.groupId) selectPersonalGroup(map, gesture.groupId);
    else if (!gesture.dragging) { map.selection.clear(); map.selectedGroupId = null; map.onSelection?.([]); }
    map.gesture = null;
    refresh(map);
    return;
  }
  if (gesture.kind === "cluster") {
    map.gesture = null;
    if (gesture.dragging) {
      map.dragEndedAt = Date.now();
      commitClusterMove(map);
      map.drag = null;
      refresh(map);
    } else if (gesture.fromLabel) map.drag = null; // a plain click is the title's own: drawing the Map again here would replace the title under the click
    else selectPersonalGroup(map, gesture.id);
    return;
  }
  const world = toWorld({ x: event.clientX, y: event.clientY }, gesture.rect, map.view);
  if (gesture.kind === "connect") {
    const dropped = connectionAt(map, gesture, world);
    map.gesture = null;
    // A tap on the handle, with no drag, asks for the lead in the same dialog as the keyboard does.
    if (!gesture.moved) {
      map.pendingConnect = null;
      map.selectedGroupId = null;
      map.selection = new Set([gesture.source]);
      map.focusId = gesture.source;
      map.onSelection?.([...map.selection]);
      requestConnect(map, { x: event.clientX, y: event.clientY });
    } else if (dropped.target) {
      map.pendingConnect = { source: dropped.source, target: dropped.target };
      map.onConnect?.(map.pendingConnect);
    } else {
      // Dropped on empty space: the menu there creates a new agent that reports to the source. A drop on a node that
      // cannot take the connection, or back on the source, only cancels it.
      map.pendingConnect = null;
      if (!dropped.invalid && !hitNode(world, paintNodes(map), map.view.zoom, 8)) map.onConnectDrop?.({ source: gesture.source, x: event.clientX, y: event.clientY, world, groupId: hitPersonalGroup(map, world)?.id ?? null });
    }
    refresh(map);
    return;
  }
  if (!gesture.dragging) {
    if (gesture.kind === "move") {
      selectOne(map, gesture.id, gesture.shift);
      map.onSelect?.(gesture.id);
    } else if (gesture.groupId) {
      selectPersonalGroup(map, gesture.groupId);
    } else {
      map.selection.clear();
      map.selectedGroupId = null;
      map.onSelection?.([]);
    }
    map.gesture = null;
    refresh(map);
    return;
  }
  if (gesture.kind === "marquee") {
    gesture.current = world;
    const ids = marqueeIds(gesture.start, gesture.current, paintNodes(map));
    map.selection = gesture.shift ? new Set([...gesture.previous, ...ids]) : new Set(ids);
    map.selectedGroupId = null;
    map.onSelection?.([...map.selection]);
  }
  if (gesture.kind === "move" && gesture.dragging) commitNodeMoves(map, gesture.ids, gesture.baselines);
  if (gesture.kind === "connect" && map.pendingConnect?.target) map.onConnect?.(map.pendingConnect);
  map.gesture = null;
  dropNodes(map);
  refresh(map);
}

export function cancelGesture(map) {
  const gesture = map.gesture;
  if (!gesture) return;
  if (gesture.kind === "move") {
    for (const [id, point] of Object.entries(gesture.baselines)) map.positions[id] = { ...point };
  }
  if (gesture.kind === "marquee") map.selection = gesture.previous;
  if (gesture.kind === "cluster") map.drag = null;
  if (gesture.kind === "connect") map.pendingConnect = null;
  if (gesture.kind === "pan") {
    map.view.x = gesture.originView.x;
    map.view.y = gesture.originView.y;
  }
  map.gesture = null;
  dropNodes(map);
  refresh(map);
}

export function centerUnit(map, id, rect) {
  const point = map.positions[id];
  if (!point) return false;
  map.autoFit = false;
  map.selection = new Set([id]);
  map.selectedGroupId = null;
  map.focusId = id;
  map.centered = id;
  map.view.x = rect.width / 2 - point.x * map.view.zoom;
  map.view.y = rect.height / 2 - point.y * map.view.zoom;
  return true;
}

export function keyDown(map, event) {
  if (event.target?.closest?.("input")) return;
  if (event.key === "Escape") {
    if (map.helpOpen) escapeHelp(map, event);
    else cancelGesture(map);
    return;
  }
  // The context menu key and Shift+F10 open the menu of the control that has the focus.
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    const unitId = focusedUnitId(event), titleId = event.target?.closest?.("[data-group-id]")?.getAttribute?.("data-group-id");
    const chosen = titleId ? { kind: "cluster", id: titleId } : unitId ? { kind: "unit", id: unitId } : map.focusId ? { kind: "unit", id: map.focusId } : null;
    if (chosen && map.onContextMenu) {
      event.preventDefault?.();
      const box = event.target?.getBoundingClientRect?.();
      map.onContextMenu({ ...chosen, x: box ? box.left + box.width / 2 : 0, y: box ? box.top + box.height / 2 : 0, keyboard: true });
      return;
    }
  }
  // Ctrl or Cmd+A picks every agent on the Map; Delete deletes the picked agents, or the picked cluster.
  if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "a") {
    event.preventDefault?.();
    map.selectedGroupId = null;
    map.selection = new Set(paintNodes(map).filter((node) => !node.person).map((node) => node.id));
    map.onSelection?.([...map.selection]);
    return;
  }
  if ((event.key === "Delete" || event.key === "Backspace") && (map.selection.size || map.selectedGroupId) && map.onDelete) {
    event.preventDefault?.();
    map.onDelete({ units: [...map.selection], cluster: map.selection.size ? null : map.selectedGroupId });
    return;
  }
  const id = map.focusId ?? [...map.selection][0] ?? null;
  if (event.key === "F2" && id) {
    event.preventDefault?.();
    map.onRename?.(id);
    return;
  }
  // Enter or Space on a Connect handle opens the connection dialog for that agent, so connecting does not need a pointer drag.
  const target = readTarget(event);
  if (target.handle === "connect" && target.unitId && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault?.();
    map.selectedGroupId = null;
    map.selection = new Set([target.unitId]);
    map.focusId = target.unitId;
    // The shell follows the map's selection, so the inspector shows the agent being connected.
    map.onSelection?.([...map.selection]);
    requestConnect(map);
    return;
  }
  const clusterId = event.target?.closest?.('[data-group-id]')?.getAttribute('data-group-id');
  if (clusterId && event.key === 'Enter') { event.preventDefault?.(); selectPersonalGroup(map, clusterId); flyToCluster(map, clusterId); return; }
  if (event.key === 'Home' || event.key.toLowerCase() === 'f') { event.preventDefault?.(); fitMap(map); return; }
  if (event.key === "Enter" && id) {
    map.inspectorId = id;
    map.selection = new Set([id]);
    map.focusId = id;
    map.onSelect?.(id);
    event.preventDefault?.();
    return;
  }
  if (event.key === " " && id) {
    selectOne(map, id, true);
    map.onSelection?.([...map.selection]);
    event.preventDefault?.();
    return;
  }
  if (!id || !map.positions[id]) return;
  map.focusId = id;
  const step = event.shiftKey ? 1 : 10;
  const next = { ...map.positions[id] };
  if (event.key === "ArrowRight") next.x += step;
  else if (event.key === "ArrowLeft") next.x -= step;
  else if (event.key === "ArrowDown") next.y += step;
  else if (event.key === "ArrowUp") next.y -= step;
  else return;
  const moved = map.selection.has(id) ? [...map.selection].filter(selected => map.positions[selected]) : [id];
  const baselines = Object.fromEntries(moved.map(movedId => [movedId, { ...map.positions[movedId] }]));
  const delta = { x: next.x - map.positions[id].x, y: next.y - map.positions[id].y };
  for (const movedId of moved) map.positions[movedId] = { x: map.positions[movedId].x + delta.x, y: map.positions[movedId].y + delta.y };
  event.preventDefault?.();
  return commitNodeMoves(map, moved, baselines);
}

// Return to 100% around a point of the screen, keeping that point still.
export function resetZoom(map, client, rect) {
  map.flight = null;
  map.autoFit = false;
  const world = toWorld({ x: client.clientX, y: client.clientY }, rect, map.view);
  map.view.zoom = 1;
  map.view.x = client.clientX - rect.left - world.x;
  map.view.y = client.clientY - rect.top - world.y;
}

export function wheelZoom(map, event, rect) {
  map.flight = null;
  map.autoFit = false;
  const client = { x: event.clientX, y: event.clientY };
  const world = toWorld(client, rect, map.view);
  const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
  map.view.zoom = map.store || map.canvasInput ? clampCanvasZoom(map.view.zoom * factor) : Math.min(2.5, Math.max(Number.MIN_VALUE, map.view.zoom * factor));
  map.view.x = client.x - rect.left - world.x * map.view.zoom;
  map.view.y = client.y - rect.top - world.y * map.view.zoom;
  event.preventDefault?.();
}

// Whether a unit can lead another: not itself, not the lead it already has and not one that reports up to it.
export function canConnect(map, sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) return false;
  const byId = new Map((map.units ?? []).map((unit) => [unit.id, unit]));
  const source = byId.get(sourceId), target = byId.get(targetId);
  if (!source || !target || source.role === "master" || target.role === "master" || target.leadId === sourceId) return false;
  const seen = new Set();
  for (let cursor = source; cursor?.leadId && !seen.has(cursor.id); cursor = byId.get(cursor.leadId)) {
    if (cursor.leadId === targetId) return false;
    seen.add(cursor.id);
  }
  return true;
}

// What the pointer is over while a connection is dragged: a unit that can be connected, a unit that cannot, or nothing.
function connectionAt(map, gesture, world) {
  const slop = gesture.pointerType === "touch" || gesture.pointerType === "pen" ? 16 : 8;
  const hit = hitNode(world, paintNodes(map), map.view.zoom, slop);
  const valid = hit && canConnect(map, gesture.source, hit.id);
  return { source: gesture.source, target: valid ? hit.id : null, invalid: hit && !valid && hit.id !== gesture.source ? hit.id : null, point: world };
}

export function requestConnect(map, point = null) {
  const ids = [...map.selection];
  map.pendingConnect = { source: ids[0] ?? null, targets: ids.slice(1) };
  map.onGroupConnect?.(map.pendingConnect, point);
}

export function requestGroupMessage(map) {
  map.pendingMessage = [...map.selection];
  map.onGroupMessage?.(map.pendingMessage);
}

export function paintNodes(map) {
  return visibleNodes(map);
}

// Everything that decides where a frame or a unit's cell is. The layout is computed again only when one of these changes.
function zoneKey(map) {
  const groups = (map.groups ?? []).map(group => [group.id, group.parentId ?? '', group.title, group.deleted ? 1 : 0, (group.members ?? []).join(','), group.link?.kind ?? ''].join('\u0001')).join('\u0002');
  const units = (map.units ?? []).filter(unit => unit.role !== 'master' && unit.role !== 'overseer' && !unit.removed)
    .map(unit => [unit.id, unit.role, unit.clusterId ?? '', unit.unit ?? ''].join('\u0001')).join('\u0002');
  const stored = Object.entries(map.saved?.groups ?? {}).filter(([key]) => key.startsWith('cluster:'))
    .map(([key, value]) => `${key}=${value?.x},${value?.y},${value?.width ?? value?.w ?? ''},${value?.height ?? value?.h ?? ''},${value?.collapsed === true ? 1 : 0}`).join(';');
  return [groups, units, stored, map.focusedFolder ?? ''].join('\u0003');
}

function zoneLayout(map) {
  const key = zoneKey(map);
  if (map.zoneCache?.key !== key) map.zoneCache = { key, layout: layoutClusters(map.groups ?? [], map.saved ?? {}, map.focusedFolder, map.units) };
  return map.zoneCache.layout;
}

export function personalZones(map) {
  if (map.store || map.canvasInput) return canvasForMap(map).frames.map(frame => ({ ...frame, group: frame, anchor: frame.bounds, compact: false }));
  const { frames } = zoneLayout(map), drag = map.drag;
  if (!drag) return frames;
  // While a cluster is dragged it, the clusters inside it and their units follow the pointer.
  return frames.map(frame => drag.ids.has(frame.group.id)
    ? { ...frame, anchor: { x: frame.anchor.x + drag.dx, y: frame.anchor.y + drag.dy }, bounds: { ...frame.bounds, x: frame.bounds.x + drag.dx, y: frame.bounds.y + drag.dy } } : frame);
}

// The cluster and every cluster inside it.
function clusterSubtree(map, id) {
  const ids = new Set([id]);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const cluster of map.groups ?? []) if (!cluster.deleted && ids.has(cluster.parentId)) ids.add(cluster.id);
  }
  return ids;
}

// The title strip of a frame, or a whole mini frame, is where a cluster is picked up.
export function hitClusterHeader(map, point) {
  return personalZones(map).filter(({ bounds: b, compact }) => point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + (compact ? b.h : FRAME_HEAD))
    .sort((a, b) => a.bounds.w * a.bounds.h - b.bounds.w * b.bounds.h || a.group.id.localeCompare(b.group.id))[0]?.group ?? null;
}

function homeFrame(map, unitId) {
  if (map.store || map.canvasInput) return null;
  const id = zoneLayout(map).homes.get(unitId);
  return id ? zoneLayout(map).frames.find(frame => frame.group.id === id) ?? null : null;
}

// A unit stays inside its cluster. One dropped outside goes back where it was; the others are kept and saved.
function commitNodeMoves(map, ids, baselines) {
  let saved = false;
  for (const id of ids) {
    const point = map.positions[id], frame = homeFrame(map, id), radius = paintNodes(map).find(node => node.id === id)?.radius ?? 21;
    if (frame && point && !frameHolds(point, radius, frame.bounds)) { map.positions[id] = { ...baselines[id] }; continue; }
    if (!point) continue;
    map.saved.nodes[id] = { x: point.x, y: point.y };
    if (map.persist) { queueLayoutPatch(map, id, point); saved = true; }
  }
  return saved ? flushLayout(map) : undefined;
}

function commitClusterMove(map) {
  const drag = map.drag;
  if (!drag) return;
  const dx = Math.round(drag.dx), dy = Math.round(drag.dy);
  if (!dx && !dy) return;
  const { frames, homes } = zoneLayout(map);
  for (const id of drag.ids) {
    const frame = frames.find(item => item.group.id === id), key = `cluster:${id}`, stored = map.saved.groups[key];
    // A cluster inside a collapsed one has no frame now, but a place it was given still moves with it.
    const base = frame?.anchor ?? (Number.isFinite(stored?.x) && Number.isFinite(stored?.y) ? stored : null);
    if (!base) continue;
    const position = { x: Math.round(base.x) + dx, y: Math.round(base.y) + dy };
    map.saved.groups[key] = { ...stored, ...position };
    if (map.persist) queueGroupPatch(map, key, position);
  }
  // The clusters beside it stay where they are: each keeps the place it has now, so closing the gap it leaves moves nothing.
  const active = new Set(frames.map(frame => frame.group.id)), parentOf = frame => active.has(frame.group.parentId) ? frame.group.parentId : null;
  const dragged = frames.find(frame => frame.group.id === drag.id);
  for (const frame of dragged ? frames : []) {
    const key = `cluster:${frame.group.id}`;
    if (drag.ids.has(frame.group.id) || parentOf(frame) !== parentOf(dragged) || Number.isFinite(map.saved.groups[key]?.x)) continue;
    const position = { x: Math.round(frame.anchor.x), y: Math.round(frame.anchor.y) };
    map.saved.groups[key] = { ...map.saved.groups[key], ...position };
    if (map.persist) queueGroupPatch(map, key, position);
  }
  // A unit the person had placed moves with its cluster; the others follow because their cell does.
  for (const [unitId, clusterId] of homes) {
    const placed = map.saved.nodes[unitId];
    if (!drag.ids.has(clusterId) || !Number.isFinite(placed?.x)) continue;
    const next = { x: placed.x + dx, y: placed.y + dy };
    map.saved.nodes[unitId] = next;
    if (map.persist) queueLayoutPatch(map, unitId, next);
  }
  settlePositions(map);
  if (map.persist) flushLayout(map);
}

function nodeExtent(node) {
  if (node.box) {
    const labelWidth = node.far ? 180 / node.zoom : 0, width = Math.max(node.box.w, labelWidth);
    return { x: node.x - width / 2, y: node.box.y, width, height: node.box.h + (node.far ? 24 / node.zoom : 0) };
  }
  const half = Math.max(node.radius, (CELL_W - 12) / 2);
  return { x: node.x - half, y: node.y - node.radius, width: half * 2, height: node.radius * 2 + 36 };
}

export function graphBounds(map) {
  // On the free canvas the graph is the cards as they are drawn and the frames around them, nothing else.
  if (map.store || map.canvasInput) {
    const model = canvasForMap(map);
    return [...canvasBoxes(model), ...roomBoxes(roomsFor(map, model, map.canvasFar?.value > 0.5))].map(box => ({ x: box.x, y: box.y, width: box.w, height: box.h }));
  }
  return [...personalZones(map).map(({ bounds: b }) => ({ x: b.x, y: b.y, width: b.w, height: b.h })),
    ...paintNodes(map).map(nodeExtent)];
}

// The core stores a new unit at {0, 0}. Once clusters exist, that origin is not a place on the Map:
// agents move inside their frame and the Overseer moves outside every frame.
export function settlePositions(map) {
  if (map?.store || map?.canvasInput) { canvasForMap(map); return; }
  if (!map?.groups?.some(group => !group.deleted)) return;
  // Only the places the person chose are kept; every other unit takes its cell again, so cells never go stale.
  const placed = placeUnits((map.units ?? []).filter(unit => unit.role !== 'master' && !unit.removed),
    { nodes: map.saved?.nodes ?? {}, groups: map.saved?.groups ?? {} }, map.groups);
  if (map.gesture?.kind === 'move' && map.gesture.dragging) for (const id of map.gesture.ids) if (map.positions[id]) placed.positions[id] = map.positions[id];
  map.positions = placed.positions;
  map.origins = placed.origins;
}

export function fitMap(map, rect = hostRect(map.host)) {
  if (map.store || map.canvasInput) return controllerFor(map).fit(rect);
  map.flight = null;
  map.focusedFolder = null;
  map.view = clusterCamera(graphBounds(map), rect, 48, 1.15);
  // While the view is the fitted one, the Map follows its stage when the stage changes size.
  map.autoFit = true;
  refresh(map);
  return map.view;
}

export function flyToCluster(map, id, rect = hostRect(map.host)) {
  if ((map.groups ?? []).some(group => group.parentId === id)) map.focusedFolder = id;
  const focused = (map.groups ?? []).find(group => group.id === map.focusedFolder);
  const hint = map.host?.querySelector?.('.map-hint');
  if (focused && hint && map.labels?.inside) hint.textContent = map.labels.inside(displayName(focused.title), (map.groups ?? []).filter(group => group.parentId === focused.id).length);
  const frame = personalZones(map).find(item => item.group.id === id);
  if (!frame) return false;
  map.autoFit = false;
  const ids = new Set([id]);
  for (let size = 0; size !== ids.size;) { size = ids.size; for (const cluster of map.groups) if (ids.has(cluster.parentId)) ids.add(cluster.id); }
  const frames = personalZones(map).filter(item => ids.has(item.group.id));
  const members = new Set(frames.flatMap(item => item.group.members));
  const bounds = [...frames.map(({ bounds: b }) => ({ x: b.x, y: b.y, width: b.w, height: b.h })),
    ...paintNodes(map).filter(node => members.has(node.id)).map(nodeExtent)];
  const to = clusterCamera(bounds, rect, 48, 1.6), from = { ...map.view }, view = map.document?.defaultView;
  const flight = {}; map.flight = flight;
  if (map.reducedMotion || view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches || !view?.requestAnimationFrame) { map.view = to; refresh(map); return true; }
  let started;
  const step = now => {
    if (map.flight !== flight || map.disposed) return;
    started ??= now;
    map.view = interpolateCamera(from, to, (now - started) / 220);
    refresh(map);
    if (now - started < 220) view.requestAnimationFrame(step);
    else map.flight = null;
  };
  view.requestAnimationFrame(step);
  return true;
}

export function hitPersonalGroup(map, point) {
  // Prefer the smallest enclosing zone; equal overlaps use stable IDs. Circles win before zones.
  return personalZones(map).filter(({ bounds: b }) => point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h)
    .sort((a, b) => a.bounds.w * a.bounds.h - b.bounds.w * b.bounds.h || a.group.id.localeCompare(b.group.id))[0]?.group ?? null;
}

export function selectPersonalGroup(map, id) {
  map.selectedGroupId = id;
  map.selection.clear();
  map.focusId = null;
  map.onPersonalGroup?.(id);
  refresh(map);
}

function visibleNodes(map) {
  if (map.store || map.canvasInput) return canvasForMap(map).cards.map(card => ({ ...card,
    x: card.box.x + card.box.w / 2, y: card.box.y + card.box.h / 2, radius: Math.min(card.box.w, card.box.h) / 2,
    label: card.title, zoom: map.view.zoom, far: (map.canvasFar?.value ?? 0) > 0.5 }));
  const indexed = new Map(map.units.map((unit) => [unit.id, unit]));
  const leads = new Set();
  for (const unit of map.units) {
    if (unit.leadId) leads.add(unit.leadId);
    if (unit.role === "overlord") leads.add(unit.id);
  }
  const drag = map.drag, homes = drag ? zoneLayout(map).homes : null;
  return [...map.units].sort(byId).flatMap((unit) => {
    if (unit.role === 'master' || unit.removed) return [];
    const key = groupKeyForUnit(unit, indexed);
    const clustered = unit.clusterId || (map.groups ?? []).some(group => !group.deleted && group.members.includes(unit.id));
    if (!clustered && key && scopeCollapsed(map.saved, key)) return [];
    if (!map.positions[unit.id]) return [];
    if (unit.role === "overseer" && !(unit.unit === "overseer" && unit.scope?.kind === "root")) return [];
    const follows = drag && drag.ids.has(homes.get(unit.id));
    return [{
      id: unit.id,
      x: map.positions[unit.id].x + (follows ? drag.dx : 0),
      y: map.positions[unit.id].y + (follows ? drag.dy : 0),
      radius: unit.role === "overseer" ? 30 : unit.role === "overlord" ? 25 : 21,
      label: unitDisplayName(unit),
      original: displayName(unit.unit),
      alias: unit.alias,
      leadId: unit.leadId ?? null,
      role: unit.role ?? "",
      roleName: unit.roleName ?? null,
      status: unit.status ?? "unknown",
      lead: unit.role !== "overseer" && leads.has(unit.id),
      overseer: unit.role === "overseer",
      person: unit.role === "master",
    }];
  });
}

function roleIcon(role) {
  if (role === "master") return "person";
  if (role === "overseer") return "crown";
  if (role === "overlord") return "hierarchy";
  if (role === "adjutant") return "adjutant";
  if (role === "executive") return "executive";
  if (role === "genesis" || role === "incubator") return "genesis";
  // A role the Map does not know keeps the plain agent mark.
  if (typeof role === "string" && Object.hasOwn(PRESET_ICON, role)) return PRESET_ICON[role];
  return "executor";
}

function markerLabel(labels, status) {
  const names = {
    working: labels.statusWorking,
    waiting: labels.statusWaiting,
    idle: labels.statusIdle,
    out: labels.statusOut,
    quota: labels.statusQuota,
  };
  return names[status] || labels.statusUnknown || "Unknown";
}

function outlines() { return []; }

function edges(map, nodes) {
  const byNode = new Map(nodes.map((node) => [node.id, node]));
  const lines = [];
  for (const node of nodes) {
    const lead = byNode.get(node.leadId);
    if (!lead) continue;
    const trimmed = edgeEndpoints(lead, node);
    lines.push({ ...trimmed, source: lead.id, target: node.id });
  }
  return lines;
}

function bindMap(host, map) {
  if (host.boundMap) return;
  host.boundMap = true;
  host.tabIndex = 0;
  host.addEventListener("focusin", (event) => {
    const id = focusedUnitId(event);
    if (id) map.focusId = id;
  });
  host.addEventListener("pointerdown", (event) => pointerDown(map, event));
  host.addEventListener("pointermove", (event) => { pointerMove(map, event); if (map.gesture?.dragging || map.gesture?.kind === "connect") refresh(map); });
  host.addEventListener("pointerup", (event) => pointerUp(map, event));
  host.addEventListener("pointercancel", () => cancelGesture(map));
  host.addEventListener("contextmenu", (event) => {
    if (!map.onContextMenu) return;
    const unitId = focusedUnitId(event), titleId = event.target?.closest?.("[data-group-id]")?.getAttribute?.("data-group-id");
    const target = unitId ? { kind: "unit", id: unitId } : titleId ? { kind: "cluster", id: titleId } : null;
    const group = target ? null : hitPersonalGroup(map, toWorld({ x: event.clientX, y: event.clientY }, hostRect(host), map.view));
    // The empty Map has its own menu, so a right click never falls through to the browser's.
    const world = toWorld({ x: event.clientX, y: event.clientY }, hostRect(host), map.view);
    const chosen = target ?? (group ? { kind: "cluster", id: group.id } : { kind: "map", world });
    event.preventDefault?.();
    // From the keyboard the event has no position, so the menu opens at the control itself.
    const box = !event.clientX && !event.clientY ? event.target?.getBoundingClientRect?.() : null;
    map.onContextMenu({ ...chosen, x: box ? box.left + box.width / 2 : event.clientX, y: box ? box.top + box.height / 2 : event.clientY });
  });
  host.addEventListener("dblclick", (event) => {
    const id = focusedUnitId(event);
    if (id) { centerUnit(map, id, hostRect(host)); map.onSelect?.(id); refresh(map); }
    else {
      const world = toWorld({ x: event.clientX, y: event.clientY }, hostRect(host), map.view);
      const group = hitPersonalGroup(map, world);
      if (group) { selectPersonalGroup(map, group.id); flyToCluster(map, group.id); }
    }
  });
  host.addEventListener("keydown", (event) => {
    // Tab changes nothing on the map; drawing again would move focus before the browser advances it.
    if (event.key === "Tab") return;
    keyDown(map, event);
    refresh(map);
  });
  host.addEventListener("wheel", (event) => {
    wheelZoom(map, event, hostRect(host));
    refresh(map);
  });
}

// A grabbed node is lifted: it shrinks slightly and turns translucent while it is held, and settles back when dropped.
const LIFT_MS = 140;
const LIFT_SHRINK = 0.08;
const LIFT_FADE = 0.3;
// One cell of the hexagonal ground, in world units.
const HEX_W = 51;
const HEX_H = 29.445;

function clock(map) {
  return map.document?.defaultView?.performance?.now?.() ?? Date.now();
}

function liftMotion(map) {
  const view = map.document?.defaultView;
  return !map.reducedMotion && !view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches && Boolean(view?.requestAnimationFrame);
}

function liftAmount(map, id) {
  const lift = map.lift;
  if (!lift || !lift.ids.has(id)) return 0;
  const done = liftMotion(map) ? Math.min(1, (clock(map) - (lift.end ?? lift.start)) / LIFT_MS) : 1;
  const eased = 1 - (1 - done) ** 3;
  return lift.end == null ? eased : 1 - eased;
}

function animateLift(map) {
  if (!liftMotion(map)) {
    if (map.lift?.end != null) map.lift = null;
    return;
  }
  const view = map.document.defaultView;
  const lift = map.lift;
  const step = () => {
    if (map.lift !== lift || map.disposed) return;
    const settled = clock(map) - (lift.end ?? lift.start) >= LIFT_MS;
    if (settled && lift.end != null) map.lift = null;
    refresh(map);
    if (!settled) view.requestAnimationFrame(step);
  };
  view.requestAnimationFrame(step);
}

function liftNodes(map, ids) {
  map.lift = { ids: new Set(ids), start: clock(map), end: null };
  animateLift(map);
}

function dropNodes(map) {
  if (!map.lift || map.lift.end != null) return;
  map.lift.end = clock(map);
  animateLift(map);
}

function refresh(map) {
  if (map.document && map.host) {
    const active = map.document.activeElement;
    const id = active?.getAttribute?.("data-unit-id");
    const handle = active?.getAttribute?.("data-handle") ?? null;
    const groupId = active?.getAttribute?.("data-group-id");
    const cardRef = active?.getAttribute?.('data-card-ref');
    const canvasGroupId = active?.getAttribute?.('data-canvas-group-id');
    const helping = Boolean(active) && active === map.helpButton;
    const focusKey = active?.getAttribute?.('data-focus-key');
    renderMap(map.document, map.host, map, map.labels ?? {});
    if (focusKey) [...(map.host.querySelectorAll?.('[data-focus-key]') ?? [])].find(node => node.getAttribute('data-focus-key') === focusKey)?.focus?.();
    // A node and its Connect handle share the unit id, so focus returns to the same kind of control.
    if (id) [...map.host.querySelectorAll(`[data-unit-id="${id}"]`)].find((node) => (node.getAttribute?.("data-handle") ?? null) === handle)?.focus?.();
    if (groupId) map.host.querySelector(`[data-group-id="${groupId}"]`)?.focus?.();
    if (cardRef) [...map.host.querySelectorAll('[data-card-ref]')].find(node => node.getAttribute('data-card-ref') === cardRef)?.focus?.();
    if (canvasGroupId) [...map.host.querySelectorAll('[data-canvas-group-id]')].find(node => node.getAttribute('data-canvas-group-id') === canvasGroupId)?.focus?.();
    if (helping) map.helpButton?.focus?.();
  }
}

// The help note closes on Escape and on a click outside it, wherever the focus is.
function setHelp(map, open) {
  const document = map.document;
  map.helpOpen = open;
  if (map.helpNote) map.helpNote.hidden = !open;
  map.helpButton?.setAttribute("aria-expanded", String(open));
  if (open && !map.helpListeners) {
    map.helpListeners = {
      pointerdown: (event) => { if (!event.target?.closest?.('[data-map-help="true"], [data-action="map-help"]')) setHelp(map, false); },
      keydown: (event) => { if (event.key === "Escape") escapeHelp(map, event); },
    };
    for (const [type, listener] of Object.entries(map.helpListeners)) document.addEventListener?.(type, listener, true);
  } else if (!open && map.helpListeners) {
    for (const [type, listener] of Object.entries(map.helpListeners)) document.removeEventListener?.(type, listener, true);
    map.helpListeners = null;
  }
}

// A panel above the help takes the first Escape; otherwise the key is spent here, so one Escape never closes the help and what is under it.
function escapeHelp(map, event) {
  if (map.layerAbove?.()) return;
  event.preventDefault?.();
  setHelp(map, false);
}

function selectOne(map, id, shift) {
  map.selectedGroupId = null;
  if (shift) {
    if (map.selection.has(id)) map.selection.delete(id);
    else map.selection.add(id);
  } else map.selection = new Set([id]);
  map.focusId = id;
}

function nodeById(map, id) {
  return paintNodes(map).find((node) => node.id === id) ?? null;
}

function readTarget(event) {
  const node = event.target?.closest?.("[data-unit-id]") ?? event.target;
  return {
    unitId: node?.dataset?.unitId ?? node?.getAttribute?.("data-unit-id") ?? null,
    handle: node?.dataset?.handle ?? node?.getAttribute?.("data-handle") ?? null,
  };
}

function hostRect(host) {
  if (!host?.getBoundingClientRect) return { left: 0, top: 0, width: 760, height: 700 };
  const rect = host.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function setCanvasSnapshot(map, snapshot) {
  map.canvasInput = snapshot;
  map.units = snapshot.units ?? [];
  if (snapshot.layout) {
    map.saved = structuredClone(snapshot.layout);
    map.saved.nodes ??= {}; map.saved.groups ??= {};
    map.authoritative = { layout: structuredClone(map.saved), revision: snapshot.layoutRevision ?? null };
    map.revision = snapshot.layoutRevision ?? null;
    for (const card of buildCanvasModel(snapshot).cards) {
      const point = card.kind === 'agent' ? map.saved.nodes[card.id] : map.saved.cards?.[card.ref];
      if (point && !map.pending.has(card.id) && !map.gesture?.ids?.includes(card.id)) {
        // The places the service saved can arrive after the first fit, when the page opens: while the view is still the fitted one, it is fitted again.
        const before = map.positions[card.id];
        if (map.autoFit && (before?.x !== point.x || before?.y !== point.y)) map.refit = true;
        map.positions[card.id] = { ...point };
      }
    }
  }
  return canvasForMap(map);
}

function canvasForMap(map) {
  const snapshot = map.store ? canvasSnapshot(map.store) : map.canvasInput;
  if (map.store && snapshot.layoutRevision !== map.canvasStoreRevision) {
    map.canvasStoreRevision = snapshot.layoutRevision;
    setCanvasSnapshot(map, snapshot);
  }
  const model = buildCanvasModel(snapshot, { layout: map.saved, positions: map.positions, far: map.canvasFar?.value ?? 0 });
  map.positions = model.positions;
  map.canvasModel = model;
  return model;
}

// The rooms of the canvas: an outline around each room's cards, and a linked copy of an agent in each other room it is in.
// Before a fit the zoom is not known yet; a far fit lands near this scale.
const FIT_FAR_ZOOM = 0.64;
function roomsFor(map, model, far = map.canvasFar?.value > 0.5, zoom = map.view?.zoom ?? 1) {
  return { outlines: [], copies: [] };
}

const ROOM_GLYPH = 'M4 4h16v16H4zM9 9h6v6H9z';

// Each room's outline (solid when it is the selected room), its name and count on the edge, its linked copies and their ties.
function drawRooms(map, dom, rooms, wires, layer) {
  const document = map.document;
  dom.rooms = { key: roomKey(rooms), outlines: new Map(), copies: new Map() };
  for (const outline of rooms.outlines) {
    const b = outline.bounds;
    const rect = canvasForElement(document, 'rect', { class: `canvas-room${outline.selected ? ' is-selected' : ''}${outline.far ? ' is-far' : ''}`, x: b.x, y: b.y, width: b.w, height: b.h,
      'data-room-outline': outline.id, 'data-room-selected': outline.selected });
    wires.append(rect);
    const caption = canvasForElement(document, 'div', { class: `canvas-room-cap${outline.selected ? ' is-selected' : ''}`, 'data-room-caption': outline.id });
    caption.append(pathIcon(document, ROOM_GLYPH, 'icon'), canvasForElement(document, 'b', {}, outline.title), canvasForElement(document, 'span', {}, outline.caption));
    Object.assign(caption.style, { left: `${b.x + 14}px`, top: `${b.y}px` });
    layer.append(caption);
    dom.rooms.outlines.set(outline.id, { rect, caption });
  }
  for (const copy of rooms.copies) {
    const tieLine = canvasForElement(document, 'path', { class: 'canvas-room-tie', d: `M${copy.tie.from.x} ${copy.tie.from.y}L${copy.tie.to.x} ${copy.tie.to.y}`, 'data-room-tie': `${copy.roomId}:${copy.unitId}` });
    wires.append(tieLine);
    const far = Boolean(copy.box.round);
    const node = canvasForElement(document, 'div', { class: 'canvas-room-copy', 'data-room-copy': copy.unitId, 'data-room': copy.roomId, 'data-far': far, role: 'img', 'aria-label': `${copy.title}, ${copy.note}` });
    const avatar = canvasForElement(document, 'span', { class: 'canvas-avatar' }); avatar.append(icon(document, roleIcon(copy.role)));
    if (far) node.append(avatar, canvasForElement(document, 'span', { class: 'canvas-far-label' }, copy.title), canvasForElement(document, 'span', { class: 'canvas-far-label canvas-far-note' }, copy.note));
    else {
      const words = canvasForElement(document, 'span', { class: 'canvas-title' });
      words.append(canvasForElement(document, 'strong', {}, copy.title), canvasForElement(document, 'small', {}, copy.note));
      node.append(avatar, words);
    }
    Object.assign(node.style, { left: `${copy.box.x}px`, top: `${copy.box.y}px`, width: `${copy.box.w}px`, height: `${copy.box.h}px` });
    layer.append(node);
    dom.rooms.copies.set(`${copy.roomId}:${copy.unitId}`, { node, tie: tieLine });
  }
}

const roomKey = rooms => [...rooms.outlines.map(outline => `${outline.id}:${outline.selected}:${outline.far}:${outline.title}:${outline.caption}`), ...rooms.copies.map(copy => `${copy.roomId}:${copy.unitId}:${copy.note}`)].join('|');

// A gesture moves the outlines and copies with the cards, without drawing the canvas again; a room that changed is drawn again.
function patchRooms(map, dom, model) {
  const rooms = roomsFor(map, model);
  if (!dom.rooms || dom.rooms.key !== roomKey(rooms)) return false;
  for (const outline of rooms.outlines) {
    const parts = dom.rooms.outlines.get(outline.id), b = outline.bounds;
    for (const [key, value] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h })) parts.rect.setAttribute(key, String(value));
    Object.assign(parts.caption.style, { left: `${b.x + 14}px`, top: `${b.y}px` });
  }
  for (const copy of rooms.copies) {
    const parts = dom.rooms.copies.get(`${copy.roomId}:${copy.unitId}`);
    Object.assign(parts.node.style, { left: `${copy.box.x}px`, top: `${copy.box.y}px` });
    parts.tie.setAttribute('d', `M${copy.tie.from.x} ${copy.tie.from.y}L${copy.tie.to.x} ${copy.tie.to.y}`);
  }
  return true;
}

export function applyCanvasEvent(map, event) {
  if (!map.store && !map.canvasInput) return false;
  const changed = recordCanvasActivity(map.canvasActivity, event, canvasForMap(map), clock(map));
  if (changed || event.name === 'notification.changed') refresh(map);
  return changed;
}

function canvasMotion(map) {
  const view = map.document?.defaultView;
  return !map.reducedMotion && !view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches && Boolean(view?.requestAnimationFrame);
}

function updateCanvasDetail(map) {
  const now = clock(map), detail = map.canvasFar ??= { goal: false, value: 0, from: 0, startedAt: now };
  const goal = canvasDetail(map.view.zoom, detail.goal);
  if (goal !== detail.goal) Object.assign(detail, { goal, from: detail.value, startedAt: now });
  const elapsed = canvasMotion(map) ? Math.min(1, (now - detail.startedAt) / 220) : 1;
  detail.value = detail.from + (Number(detail.goal) - detail.from) * (1 - (1 - elapsed) ** 3);
  return elapsed < 1 && detail.value !== Number(detail.goal);
}

function animateCanvas(map, moving) {
  const view = map.document?.defaultView;
  if (map.canvasFrame || map.disposed || !view?.requestAnimationFrame || !moving) return;
  map.canvasFrame = view.requestAnimationFrame(() => { map.canvasFrame = null; if (!map.disposed) refresh(map); });
}

// The canvas is drawn with the rules of styles.css (.map[data-canvas="free"]): the content policy allows no inline style element.

// The screen width a far name may take without reaching the next name in its row: the gap to the nearest mark whose
// name sits at about the same height, less a margin, between 56 and 180 pixels.
function farLabelRoom(cards, card, zoom) {
  const cx = card.box.x + card.box.w / 2, cy = card.box.y + card.box.h / 2;
  let nearest = Infinity;
  for (const other of cards) {
    if (other === card) continue;
    const ox = other.box.x + other.box.w / 2, oy = other.box.y + other.box.h / 2;
    if (Math.abs(oy - cy) * zoom < 24) nearest = Math.min(nearest, Math.abs(ox - cx) * zoom);
  }
  return Math.max(56, Math.min(180, Math.floor(nearest - 12)));
}

function canvasForElement(document, tag, attributes = {}, content = null) {
  const node = tag === 'path' || tag === 'g' || tag === 'circle' || tag === 'rect' || tag === 'svg'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (content !== null) node.textContent = String(content);
  return node;
}

// The language the canvas speaks: the viewer's own setting, else the page's.
function canvasLanguage(map) {
  return map.store?.viewer?.language ?? map.store?.settings?.settings?.language ?? map.store?.view?.settings?.language ?? map.document?.documentElement?.lang ?? 'en';
}

// The record a write returned, taken into what the canvas draws at once; the stream and the next read confirm it.
function applyCanvasRecord(map, collection, record) {
  if (!record?.id) return;
  const index = { cards: 'canvasCards', groups: 'canvasGroups', connections: 'canvasConnections' }[collection];
  if (map.store) { map.store.indexes[index].set(record.id, record); return; }
  const canvas = map.canvasInput.canvas ??= { cards: [], groups: [], connections: [] };
  const list = canvas[collection] ??= [];
  const at = list.findIndex(item => item.id === record.id);
  if (at >= 0) list[at] = record; else list.push(record);
}

function refreshCanvasData(map) {
  if (!map.api || !map.store || map.disposed) return Promise.resolve(null);
  // The canvas records and the layout revision they were written against: a card made at a point changes both.
  return Promise.all([loadResource(map.store, map.api, '/canvas', 'canvas'), map.inFlight ? null : refreshCurrentLayout(map)])
    .then(() => { if (!map.disposed) refresh(map); }, () => null);
}

// The screen position of a card's bottom left corner, where its menu opens from the keyboard.
function cardScreenBox(map, card) {
  const rect = hostRect(map.host);
  return { x: rect.left + map.view.x + card.box.x * map.view.zoom, y: rect.top + map.view.y + (card.box.y + card.box.h) * map.view.zoom + 6 };
}

function controllerFor(map) {
  if (map.controller) return map.controller;
  const controller = createCanvasController(map, {
    redraw: () => refresh(map),
    patch: (viewOnly) => schedulePatch(map, viewOnly),
    model: () => canvasForMap(map),
    // Fit frames the room outlines too, as they are drawn at that detail.
    modelAt: (far) => {
      const snapshot = map.store ? canvasSnapshot(map.store) : map.canvasInput;
      const model = buildCanvasModel(snapshot, { layout: map.saved, positions: map.positions, far });
      return { ...model, frames: [...model.frames, ...roomBoxes(roomsFor(map, model, far > 0.5, far > 0.5 ? FIT_FAR_ZOOM : 1)).map((bounds, index) => ({ id: `room:${index}`, bounds }))] };
    },
    setDetail: (far) => { Object.assign(map.canvasFar ??= {}, { goal: far, value: far ? 1 : 0, from: far ? 1 : 0, startedAt: clock(map) }); },
    language: () => canvasLanguage(map),
    queueLayoutPatch, flushLayout,
    refreshCanvas: () => refreshCanvasData(map),
    applyRecord: (collection, record) => { applyCanvasRecord(map, collection, record); },
    capture: (event) => { try { map.host?.setPointerCapture?.(event.pointerId); } catch { /* the gesture goes on without capture */ } },
    cardScreenBox: (card) => cardScreenBox(map, card),
    panMode: (on) => map.host?.setAttribute?.('data-pan', String(on)),
    focusHost: () => { if (map.host && map.document?.activeElement !== map.host) map.host.focus?.({ preventScroll: true }); },
  });
  map.controller = controller;
  return controller;
}

// A frame of the gesture is drawn without drawing the canvas again: the elements stay, so a hover, a transition and the focus survive.
function schedulePatch(map, viewOnly = false) {
  const view = map.document?.defaultView;
  if (!view?.requestAnimationFrame) { patchCanvas(map, viewOnly); return; }
  map.patchViewOnly = map.patchFrame ? Boolean(map.patchViewOnly && viewOnly) : Boolean(viewOnly);
  if (map.patchFrame) return;
  map.patchFrame = view.requestAnimationFrame(() => { const only = map.patchViewOnly; map.patchFrame = null; map.patchViewOnly = false; if (!map.disposed) patchCanvas(map, only); });
}

function cardState(map, card) {
  const state = map.canvas;
  if (map.gesture?.dragging && map.gesture.ids?.includes(card.id) && map.gesture.kind !== 'pan') return 'lift';
  if (state?.pressed === card.id) return 'press';
  if (state?.settling?.has(card.id)) return 'settle';
  return null;
}

function applyCanvasView(map, dom) {
  const zoom = map.view.zoom;
  dom.layer.style.transform = `translate(${map.view.x}px,${map.view.y}px) scale(${zoom})`;
  dom.group.setAttribute('transform', `translate(${map.view.x} ${map.view.y}) scale(${zoom})`);
  dom.host.style.backgroundSize = `${28 * zoom}px ${28 * zoom}px`;
  dom.host.style.backgroundPosition = `${map.view.x}px ${map.view.y}px`;
}

// What a gesture adds on top of the drawing: the dashed place a held card left, the marquee and the wire that follows the pointer.
function drawOverlay(map, dom, model) {
  const document = map.document, state = map.canvas ?? {};
  const layer = [], wires = [];
  if (map.gesture?.dragging && map.gesture.kind === 'move' && state.ghosts) {
    for (const [id, point] of Object.entries(state.ghosts)) {
      const card = model.cards.find(item => item.id === id);
      if (!card) continue;
      const ghost = canvasForElement(document, 'div', { class: 'canvas-ghost', 'aria-hidden': true, 'data-ghost': card.ref, 'data-round': Boolean(card.box.round) });
      Object.assign(ghost.style, { left: `${point.x + (card.box.x - card.x)}px`, top: `${point.y + (card.box.y - card.y)}px`, width: `${card.box.w}px`, height: `${card.box.h}px` });
      layer.push(ghost);
    }
  }
  if (map.gesture?.kind === 'marquee' && map.gesture.dragging) {
    const { start, current } = map.gesture;
    const marquee = canvasForElement(document, 'div', { class: 'canvas-marquee', 'aria-hidden': true, 'data-marquee': 'true' });
    Object.assign(marquee.style, { left: `${Math.min(start.x, current.x)}px`, top: `${Math.min(start.y, current.y)}px`, width: `${Math.abs(current.x - start.x)}px`, height: `${Math.abs(current.y - start.y)}px` });
    layer.push(marquee);
  }
  const pending = map.pendingConnect;
  const source = pending?.source ? model.byRef.get(pending.source) : null;
  if (source && pending.point) {
    const target = pending.target ? model.byRef.get(pending.target) : null;
    const end = target ? target.box : { x: pending.point.x - 1, y: pending.point.y - 1, w: 2, h: 2 };
    const others = model.cards.filter(card => card.ref !== source.ref && card.ref !== target?.ref).map(card => ({ key: card.ref, box: card.box }));
    const route = routeAll([{ a: source.box, b: end, ka: source.ref, kb: target?.ref ?? 'pointer' }], others)[0];
    wires.push(canvasForElement(document, 'path', { class: 'canvas-wire canvas-live', d: route.d, 'data-valid': Boolean(target), 'data-connection-live': `${source.ref}:${target?.ref ?? ''}` }),
      canvasForElement(document, 'path', { class: 'canvas-arrow canvas-live', d: route.arrow }));
  }
  dom.overlayLayer.replaceChildren(...layer);
  dom.overlayWires.replaceChildren(...wires);
}

// The marks the card tools draw that the shared icon set does not: the open mark and the three dots of More (the approved frames).
export const TOOL_PATHS = Object.freeze({
  open: 'M14 4h6v6M20 4l-9 9M18 13v7H4V6h7',
  more: 'M5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0',
});

// The bar of a pick goes above everything the pick spans (its cards and the frames that hold them), clear of every card, every frame
// name and the zoom bar, and below only when there is no room above. Measured on screen, then set in world units.
function placeSelectionBarOn(map, host, rect, bar, box) {
  const view = map.view, zoom = view.zoom, model = map.canvasModel;
  if (!model) return;
  const screen = b => ({ left: rect.left + view.x + b.x * zoom, top: rect.top + view.y + b.y * zoom, right: rect.left + view.x + (b.x + b.w) * zoom, bottom: rect.top + view.y + (b.y + b.h) * zoom });
  const picked = model.cards.filter(card => map.selection.has(card.id)), refs = new Set(picked.map(card => card.ref));
  // The bar goes above the cards of the pick and above the projects that hold them, so it never covers a project's name or its folder.
  const holders = (model.projects ?? []).filter(project => project.members.some(id => map.selection.has(id))).map(project => project.bounds);
  const spans = [...picked.map(card => card.box), ...holders, ...model.frames.filter(frame => (frame.members ?? []).some(ref => refs.has(ref))).map(frame => frame.bounds)].map(screen);
  if (!spans.length) return;
  const anchor = { left: Math.min(...spans.map(b => b.left)), top: Math.min(...spans.map(b => b.top)), right: Math.max(...spans.map(b => b.right)), bottom: Math.max(...spans.map(b => b.bottom)) };
  const obstacles = [...host.querySelectorAll('.canvas-card, .canvas-frame-title, .canvas-project-folder, .map-zoom')].map(node => node.getBoundingClientRect()).filter(b => b.width > 0 && b.height > 0)
    .map(b => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom }));
  const spot = placeSelectionBar({ size: { w: box.width, h: box.height }, anchor, obstacles, stage: { left: rect.left, top: rect.top, right: rect.right ?? rect.left + rect.width, bottom: rect.bottom ?? rect.top + rect.height } });
  bar.style.left = `${(spot.left - rect.left - view.x) / zoom}px`;
  bar.style.top = `${(spot.top - rect.top - view.y) / zoom}px`;
  bar.setAttribute('data-placed', 'true');
  if (spot.below) bar.setAttribute('data-below', 'true');
}

// The tools of a card keep inside the stage: shifted sideways when they would cross an edge, and below the card when there is no room
// above it. They are measured on screen, so this runs after the drawing is in the page.
function placeFloating(map, host) {
  const rect = host.getBoundingClientRect?.();
  if (!rect?.width) return;
  for (const element of host.querySelectorAll?.('.canvas-tools, .canvas-selbar') ?? []) {
    const box = element.getBoundingClientRect?.();
    if (!box?.width) continue;
    if (element.getAttribute('data-selection-count') !== null) { placeSelectionBarOn(map, host, rect, element, box); continue; }
    if (box.top < rect.top + 8) {
      element.setAttribute('data-below', 'true');
      const card = map.canvasDom?.cards.get(element.getAttribute('data-tools-for'));
      const name = card?.querySelector?.('.canvas-far-label')?.getBoundingClientRect?.();
      const bottom = Number(element.getAttribute('data-anchor-bottom'));
      element.style.top = `${name?.height ? Math.max(bottom, (name.bottom - rect.top - map.view.y) / map.view.zoom) : bottom}px`;
    }
    const shift = box.left < rect.left + 8 ? rect.left + 8 - box.left : box.right > rect.right - 8 ? rect.right - 8 - box.right : 0;
    if (shift) element.style.setProperty?.('--canvas-tools-shift', `${shift / map.view.zoom}px`);
  }
}

export { placeFloating as placeCanvasFloating };

function patchCanvas(map, viewOnly = false) {
  const dom = map.canvasDom;
  if (!dom || dom.host !== map.host || !map.host) { refresh(map); return; }
  if (viewOnly && dom.zoom === map.view.zoom) { applyCanvasView(map, dom); return; }
  if (dom.zoom !== map.view.zoom) { refresh(map); return; }
  const model = canvasForMap(map);
  const same = model.cards.length === dom.cards.size && model.cards.every(card => dom.cards.has(card.ref))
    && model.connections.length === dom.edges.size && model.connections.every(edge => dom.edges.has(edge.id))
    && model.frames.length === dom.frames.size && model.frames.every(frame => dom.frames.has(frame.id))
    && (model.projects ?? []).length === (dom.projects?.size ?? 0) && (model.projects ?? []).every(project => dom.projects?.get(project.id)?.sig === projectSignature(map, project));
  if (!same || map.canvasFar?.value !== dom.far) { refresh(map); return; }
  applyCanvasView(map, dom);
  const drop = (element, name) => { if (element.hasAttribute?.(name) ?? element.getAttribute(name) !== null) element.removeAttribute(name); };
  for (const card of model.cards) {
    const element = dom.cards.get(card.ref), b = card.box;
    Object.assign(element.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
    const mode = cardState(map, card);
    if (mode) element.setAttribute('data-state', mode); else drop(element, 'data-state');
    element.setAttribute('aria-pressed', String(map.selection.has(card.id)));
    const pending = map.pendingConnect;
    if (pending?.source === card.ref) element.setAttribute('data-source', 'true'); else drop(element, 'data-source');
    if (pending?.target === card.ref) element.setAttribute('data-target', 'valid');
    else if (pending?.invalid === card.ref) element.setAttribute('data-target', 'invalid');
    else drop(element, 'data-target');
  }
  for (const edge of model.connections) {
    const parts = dom.edges.get(edge.id);
    parts.line.setAttribute('d', edge.route.d); parts.arrow.setAttribute('d', edge.route.arrow); parts.dot.setAttribute('d', edge.route.dot);
    placeWireLabel(parts.tag, edge.route);
  }
  for (const frame of model.frames) {
    const parts = dom.frames.get(frame.id), b = frame.bounds;
    for (const [key, value] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h })) parts.rect.setAttribute(key, String(value));
    Object.assign(parts.title.style, { left: `${b.x + 12}px`, top: `${b.y + 8}px`, maxWidth: `${b.w - 24}px` });
  }
  for (const project of model.projects ?? []) placeProject(dom.projects.get(project.id), project.bounds, map.view.zoom);
  if (!patchRooms(map, dom, model)) { refresh(map); return; }
  drawOverlay(map, dom, model);
}

// What a wire says (board 6-06a): "Lead" on the wire from a lead to the agent it leads, "Reports to" on the one back to the lead.
function wireLabel(model, edge, language) {
  const from = model.byRef.get(edge.from), to = model.byRef.get(edge.to);
  if (from?.kind !== 'agent' || to?.kind !== 'agent') return '';
  if (edge.kind === 'lead' || to.unit?.leadId === from.id) return startText(language, 'mapLead');
  return from.unit?.leadId === to.id ? startText(language, 'mapReportsTo') : '';
}

function placeWireLabel(tag, route) {
  if (!tag || !/[0-9]/.test(route?.d ?? '')) return;
  const [x, y] = canvasRoutePoint(route, 0.5);
  Object.assign(tag.style, { left: `${x}px`, top: `${y}px` });
}

// A wire that was just removed stays as a dashed trace for the length of the Undo (board 6-06b).
const GHOST_MS = 10000;
function liveGhosts(map, model) {
  const now = Date.now();
  map.ghostWires = (map.ghostWires ?? []).filter(ghost => now - ghost.at < GHOST_MS && !model.connections.some(edge => edge.id === ghost.id));
  return map.ghostWires;
}

// The folder a project is linked to, as far as the records say; the service keeps the path of a link with the device that owns it.
function projectFolder(map, project) {
  const link = project.link ?? {}, record = project.record ?? {};
  const direct = link.path ?? link.localPath ?? record.path ?? record.localPath ?? map.projectPath?.(record);
  if (direct) return String(direct);
  const known = (map.store?.view?.projects ?? map.canvasInput?.projects ?? []).find(item => link.projectId && (item.id === link.projectId || item.name === link.projectId));
  return known?.localPath ? String(known.localPath) : '';
}

// What decides whether a drawn project is still right: its name, its folder, whether it is folded, how many agents it holds and whether it is picked.
function projectSignature(map, project) {
  return [project.title, projectFolder(map, project), project.folded, project.count, map.selectedGroupId === project.id, project.kind ?? '', project.repos ?? ''].join('\u0000');
}

function placeProject(parts, bounds, zoom = 1) {
  if (!parts) return;
  // Zoomed out, the name of a project keeps a readable size: it is drawn larger than the world and shortened to the frame.
  const scale = zoom < 1 ? 1 / zoom : 1;
  parts.head.style.transform = scale === 1 ? '' : `scale(${scale})`;
  parts.head.style.transformOrigin = '0 0';
  for (const [key, value] of Object.entries({ x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h })) parts.rect.setAttribute(key, String(value));
  Object.assign(parts.head.style, { left: `${bounds.x + 11}px`, top: `${bounds.y + 9}px`, width: `${(bounds.w - 22) / scale}px` });
  if (parts.add) Object.assign(parts.add.style, { left: `${bounds.x}px`, top: `${bounds.y + 74}px`, width: `${bounds.w}px` });
}

function drawProject(map, dom, project, wires, layer, language, controller) {
  const document = map.document, bounds = project.bounds, folder = projectFolder(map, project);
  const picked = map.selectedGroupId === project.id;
  const rect = canvasForElement(document, 'rect', { class: 'canvas-frame canvas-project', x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h, rx: 14,
    'data-project-frame': project.id, 'data-selected': String(picked), 'data-folded': String(project.folded), ...(project.kind ? { 'data-project-kind': project.kind } : {}) });
  wires.append(rect);
  const head = canvasForElement(document, 'div', { class: 'canvas-project-head', 'data-canvas-ui': 'project', 'data-project-id': project.id });
  const title = canvasForElement(document, 'button', { type: 'button', class: 'canvas-frame-title canvas-project-title', 'data-project-title': project.id, 'aria-label': project.title,
    'aria-pressed': String(picked) });
  title.append(canvasForElement(document, 'span', { class: 'canvas-project-name' }, project.title));
  // An environment says how many repositories it holds (open or folded); a lone repository and a tile say nothing; a folded project says how many agents.
  if (project.kind === 'environment') title.append(canvasForElement(document, 'span', { class: 'canvas-project-count' }, startText(language, project.repos === 1 ? 'mapProjectRepositoryOne' : 'mapProjectRepositories', { count: project.repos })));
  else if (project.folded && !project.kind) title.append(canvasForElement(document, 'span', { class: 'canvas-project-count' }, startText(language, project.count === 1 ? 'mapProjectAgentOne' : 'mapProjectAgents', { count: project.count })));
  title.addEventListener('click', () => { if (!map.dragEndedAt || Date.now() - map.dragEndedAt > 250) map.onPersonalGroup?.(project.id); });
  head.append(title);
  if (folder && project.kind !== 'tile') {
    const place = canvasForElement(document, 'span', { class: 'canvas-project-folder', title: folder });
    place.append(icon(document, 'folder'), canvasForElement(document, 'span', { class: 'canvas-project-path' }, folder));
    head.append(place);
  }
  layer.append(head);
  const parts = { rect, head, sig: projectSignature(map, project) };
  // A project with no agent offers the first one in its middle; the app opens its own menu of the project when it has no handler for it.
  if (!project.folded && project.count === 0 && !project.kind) {
    const row = canvasForElement(document, 'div', { class: 'canvas-project-empty', 'data-canvas-ui': 'project', 'data-project-id': project.id });
    const add = canvasForElement(document, 'button', { type: 'button', class: 'canvas-project-add', 'data-action': 'project-add-agent', 'data-project-add': project.id });
    add.append(icon(document, 'plus'), canvasForElement(document, 'span', {}, startText(language, 'mapAddAgent')));
    add.addEventListener('click', event => {
      const box = add.getBoundingClientRect?.();
      if (map.onAddAgent) map.onAddAgent(project.id); else map.onContextMenu?.({ kind: 'cluster', id: project.id, x: box?.left ?? event.clientX, y: box ? box.bottom + 6 : event.clientY });
    });
    row.append(add);
    layer.append(row);
    parts.add = row;
  }
  placeProject(parts, bounds, map.view.zoom);
  dom.projects.set(project.id, parts);
}

function renderCanvas(document, host, map, labels) {
  const controller = controllerFor(map), state = controller.state;
  // A new stage has no pointer over any card yet: hover tools wait for the pointer to move, while the keyboard's tools stay.
  if (map.canvasDom && map.canvasDom.host !== host && !state.toolsKeyboard) { state.toolsRef = null; state.hoverRef = null; }
  const morphing = updateCanvasDetail(map), model = canvasForMap(map), zoom = map.view.zoom;
  const language = canvasLanguage(map);
  const t = (key, variables) => text(language, key, variables);
  const dom = { host, zoom, far: map.canvasFar.value, cards: new Map(), edges: new Map(), frames: new Map() };
  host.setAttribute('data-canvas', 'free');
  host.setAttribute('data-motion', map.reducedMotion || document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'reduced' : 'full');
  host.style.backgroundSize = `${28 * zoom}px ${28 * zoom}px`;
  host.style.backgroundPosition = `${map.view.x}px ${map.view.y}px`;
  const svg = canvasForElement(document, 'svg', { class: 'map-edges', 'aria-hidden': true });
  const wires = canvasForElement(document, 'g', { transform: `translate(${map.view.x} ${map.view.y}) scale(${zoom})` });
  const layer = canvasForElement(document, 'div', { class: 'canvas-world', 'data-detail': map.canvasFar.goal ? 'far' : 'near' });
  dom.layer = layer; dom.group = wires;
  layer.style.transform = `translate(${map.view.x}px,${map.view.y}px) scale(${zoom})`;
  layer.style.setProperty?.('--canvas-inverse-zoom', String(1 / zoom));
  const editing = state.editing;
  // The rooms lie under everything else: their outlines first, then the canvas's own groups, the wires and the cards.
  drawRooms(map, dom, roomsFor(map, model), wires, layer);
  for (const frame of model.frames) {
    const b = frame.bounds;
    const rect = canvasForElement(document, 'rect', { class: 'canvas-frame', x: b.x, y: b.y, width: b.w, height: b.h, 'data-canvas-group': frame.id });
    wires.append(rect);
    let title;
    if (editing?.ref === `group:${frame.id}`) {
      title = canvasForElement(document, 'input', { type: 'text', class: 'canvas-frame-title canvas-frame-input', 'data-canvas-ui': 'group', 'data-canvas-editor': editing.ref,
        'aria-label': t('canvasGroupRename'), maxlength: 240 });
      title.value = editing.text;
      title.addEventListener('input', () => controller.typeEdit(title.value));
      title.addEventListener('blur', () => { if (!state.rendering) controller.commitEdit(title.value); });
      title.addEventListener('keydown', event => {
        event.stopPropagation?.();
        if (event.key === 'Enter') { event.preventDefault?.(); if (title.blur) title.blur(); else controller.commitEdit(title.value); }
        else if (event.key === 'Escape') { event.preventDefault?.(); controller.cancelEdit(); }
      });
    } else {
      title = canvasForElement(document, 'button', { type: 'button', class: 'canvas-frame-title', 'data-canvas-group-id': frame.id, 'aria-label': frame.title }, frame.title);
      title.addEventListener('click', () => { if (!map.dragEndedAt || Date.now() - map.dragEndedAt > 250) map.onCanvasGroupSelect?.(frame.id); });
    }
    Object.assign(title.style, { left: `${b.x + 12}px`, top: `${b.y + 8}px`, maxWidth: `${b.w - 24}px` });
    dom.frames.set(frame.id, { rect, title });
    layer.append(title);
  }
  dom.projects = new Map();
  for (const project of model.projects ?? []) drawProject(map, dom, project, wires, layer, language, controller);
  const pulses = liveCanvasActivity(map.canvasActivity, clock(map));
  for (const ghost of liveGhosts(map, model)) wires.append(canvasForElement(document, 'path', { class: 'canvas-wire canvas-ghost', 'data-kind': ghost.kind, 'data-ghost': ghost.id, d: ghost.d }));
  for (const edge of model.connections) {
    const live = pulses.filter(pulse => pulse.edgeId === edge.id);
    const attributes = { 'data-kind': edge.kind, 'data-live': live.length > 0, 'data-connection-id': edge.id };
    const line = canvasForElement(document, 'path', { ...attributes, class: 'canvas-wire', d: edge.route.d });
    const arrow = canvasForElement(document, 'path', { ...attributes, class: 'canvas-arrow', d: edge.route.arrow });
    const dot = canvasForElement(document, 'path', { ...attributes, class: 'canvas-arrow', d: edge.route.dot });
    wires.append(line, arrow, dot);
    const words = map.canvasFar.value > 0.5 || map.canvasFar.goal ? '' : wireLabel(model, edge, language);
    const tag = words ? canvasForElement(document, 'span', { class: 'canvas-wire-label', 'data-connection-label': edge.id, 'data-canvas-ui': 'wire' }, words) : null;
    if (tag) { placeWireLabel(tag, edge.route); layer.append(tag); }
    dom.edges.set(edge.id, { line, arrow, dot, tag });
    for (const pulse of live) {
      const fraction = canvasMotion(map) ? (clock(map) - pulse.startedAt) / 900 : 0.5;
      const [x, y] = canvasRoutePoint(edge.route, pulse.reverse ? 1 - fraction : fraction);
      wires.append(canvasForElement(document, 'circle', { class: 'canvas-pulse', cx: x, cy: y, r: 7, 'data-message-id': pulse.messageId,
        'data-motion': canvasMotion(map) ? 'travelling' : 'static', 'data-delivery': map.canvasActivity.notices.get(`${pulse.messageId}\0${edge.id}`) ?? 'stored' }));
    }
  }
  dom.overlayWires = canvasForElement(document, 'g', { class: 'canvas-overlay-wires' });
  wires.append(dom.overlayWires);
  svg.append(wires);
  // The tools of the card under the pointer, or of the card the keyboard is on. They sit right after their card, so Tab reaches them next.
  const toolsCard = state.toolsRef && !map.gesture?.dragging && !editing ? model.byRef.get(state.toolsRef) : null;
  const buildTools = () => {
    const tools = canvasForElement(document, 'div', { class: 'canvas-tools', role: 'toolbar', 'data-canvas-ui': 'tools', 'data-tools-for': toolsCard.ref,
      'aria-label': t('canvasCardActions', { name: toolsCard.title || t('canvasNewNote') }) });
    Object.assign(tools.style, { left: `${toolsCard.box.x + toolsCard.box.w / 2}px`, top: `${toolsCard.box.y}px` });
    tools.setAttribute('data-anchor-bottom', String(toolsCard.box.y + toolsCard.box.h));
    // Open carries the open mark, Message the chat mark, and More is the three dots alone, named for the keyboard and for hover.
    const wanted = toolsCard.kind === 'agent' ? [['open', t('cardOpen'), 'open'], ['message', t('cardMessage'), 'chats'], ['more', t('cardMore'), 'more']]
      : toolsCard.kind === 'note' ? [['more', t('cardMore'), 'more']] : [['open', t('cardOpen'), 'open'], ['more', t('cardMore'), 'more']];
    for (const [action, label, glyph] of wanted) {
      const tool = canvasForElement(document, 'button', { type: 'button', class: 'canvas-tool', 'data-tool': action, 'data-focus-key': `tool:${toolsCard.ref}:${action}`,
        'aria-label': `${label}, ${toolsCard.title}`, ...(action === 'more' ? { title: label } : {}) });
      tool.append(TOOL_PATHS[glyph] ? pathIcon(document, TOOL_PATHS[glyph]) : icon(document, glyph));
      if (action !== 'more') tool.append(canvasForElement(document, 'span', {}, label));
      tool.addEventListener('click', event => {
        const box = tool.getBoundingClientRect?.();
        controller.toolAction(action, toolsCard.ref, box ? { x: box.left, y: box.bottom + 6 } : cardScreenBox(map, toolsCard));
        event?.stopPropagation?.();
      });
      tools.append(tool);
    }
    tools.addEventListener('pointerenter', () => controller.hover(toolsCard.ref));
    return tools;
  };
  // A card that was not there at the last drawing arrives: it settles in from 104 percent in 220 ms and reads "Arriving" while it does (board 6-07b).
  const now = Date.now(), seen = map.seenCards;
  map.seenCards = new Set(model.cards.map(card => card.ref));
  map.arrivals ??= new Map();
  if (seen) for (const card of model.cards) if (card.kind === 'agent' && !seen.has(card.ref)) map.arrivals.set(card.ref, now);
  for (const [ref, at] of map.arrivals) if (now - at >= ARRIVE_MS) map.arrivals.delete(ref);
  const arriving = new Set(map.arrivals.keys());
  if (arriving.size && !map.arrivalTimer) map.arrivalTimer = (document.defaultView?.setTimeout ?? setTimeout)(() => { map.arrivalTimer = null; if (!map.disposed) refresh(map); }, ARRIVE_MS + 20);
  for (const card of model.cards) {
    const far = map.canvasFar.value > 0.5;
    const editor = editing?.ref === card.ref && card.kind === 'note';
    const attributes = { class: 'canvas-card', 'data-card-ref': card.ref, 'data-kind': card.kind, 'data-far': far, 'aria-label': card.title || t('canvasNewNote') };
    const mode = cardState(map, card);
    if (mode) attributes['data-state'] = mode;
    if (card.kind === 'agent') attributes['data-status'] = card.status;
    if (arriving.has(card.ref)) attributes['data-arriving'] = 'true';
    if (map.pendingConnect?.source === card.ref) attributes['data-source'] = 'true';
    if (map.pendingConnect?.target === card.ref) attributes['data-target'] = 'valid';
    else if (map.pendingConnect?.invalid === card.ref) attributes['data-target'] = 'invalid';
    // A note being edited is not a button: a text field cannot live inside one.
    const button = editor ? canvasForElement(document, 'div', { ...attributes, role: 'group' })
      : canvasForElement(document, 'button', { type: 'button', ...attributes, 'aria-pressed': map.selection.has(card.id) });
    if (card.kind === 'agent') button.setAttribute('data-unit-id', card.id);
    const b = card.box;
    Object.assign(button.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
    const glyph = card.kind === 'agent' ? roleIcon(card.role) : card.kind === 'repository' ? 'folder' : card.kind === 'board' ? 'blueprint' : 'document';
    if (far) {
      // A far name keeps its size, so it gets only the room its row leaves: half the distance to the nearest mark beside it.
      const label = canvasForElement(document, 'span', { class: 'canvas-far-label' }, card.title);
      const room = farLabelRoom(model.cards, card, zoom);
      if (room < 180) Object.assign(label.style, { width: `${room}px`, marginLeft: `${-room / 2}px` });
      button.append(icon(document, glyph), label);
      if (card.kind === 'agent') button.append(canvasForElement(document, 'i', { class: 'canvas-mark canvas-far-mark', 'data-status': card.status, 'aria-hidden': true }));
    } else if (card.kind === 'agent') {
      const avatar = canvasForElement(document, 'span', { class: 'canvas-avatar' }); avatar.append(icon(document, glyph));
      const title = canvasForElement(document, 'span', { class: 'canvas-title' });
      const runtime = [roleLabel(language, card.role, card.roleName), card.client ? clientLabel(card.client, language) : '', card.account, card.model].filter(Boolean).join(', ');
      const provider = card.client ? clientLabel(card.client, language) : roleLabel(language, card.role, card.roleName);
      title.append(canvasForElement(document, 'strong', {}, card.title), canvasForElement(document, 'small', { title: runtime }, provider));
      const activity = canvasForElement(document, 'span', { class: 'canvas-activity' });
      const status = ['working', 'waiting', 'idle', 'out', 'quota', 'stopped', 'failed', 'signedout', 'limit'].includes(card.status) ? card.status : 'unknown';
      // A lasting state of the session names itself on the card, as on its row (B21b).
      const lasting = liveRowText(card.live, language, id => id === 'lyra' ? 'Local' : clientLabel(id, language));
      // An agent on a computer that stopped answering says so on its card, as on its row (B21e).
      const place = cardPlace(map, card);
      const label = arriving.has(card.ref) ? startText(language, 'mapArriving') : place?.away ? notAnsweringText(language, place.machine) : card.permission ? t('waitingForPermission') : lasting || unitContext(language, card.activity) || (['stopped', 'failed', 'signedout', 'limit'].includes(status) ? '' : t(`status${status[0].toUpperCase()}${status.slice(1)}`));
      activity.append(canvasForElement(document, 'i', { class: 'canvas-mark', 'data-status': place?.away ? 'idle' : card.permission ? 'waiting' : card.status, 'aria-hidden': true }),
        canvasForElement(document, 'span', { title: label }, label));
      button.append(avatar, title, activity);
    } else if (card.kind === 'note') {
      if (editor) {
        const field = canvasForElement(document, 'textarea', { class: 'canvas-note-editor', 'data-canvas-ui': 'note', 'data-canvas-editor': card.ref, 'aria-label': t('canvasNoteLabel'), rows: 3 });
        field.value = editing.text;
        field.addEventListener('input', () => controller.typeEdit(field.value));
        field.addEventListener('blur', () => { if (!state.rendering) controller.commitEdit(field.value); });
        field.addEventListener('keydown', event => {
          event.stopPropagation?.();
          if (event.key === 'Escape') { event.preventDefault?.(); controller.cancelEdit(); }
          else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault?.(); if (field.blur) field.blur(); else controller.commitEdit(field.value); }
        });
        button.append(field);
      } else button.append(canvasForElement(document, 'span', { class: 'canvas-note-text' }, card.text));
    } else button.append(icon(document, glyph), canvasForElement(document, 'span', { class: 'canvas-resource-name' }, card.title));
    if (card.kind === 'agent') {
      const badges = canvasForElement(document, 'span', { class: 'canvas-badges' });
      // The badge counts the asks that wait on the person, not unread messages (B21b).
      for (const [kind, count] of [['pending', card.pending]]) if (count > 0) badges.append(canvasForElement(document, 'span',
        { class: 'canvas-badge', 'data-badge': kind, 'aria-label': kind === 'unread' ? labels.unread?.(count) ?? String(count)
          : t(count === 1 ? 'waitingCountOne' : 'waitingCountOther', { count }) }, count));
      button.append(badges);
      // The computer it runs on, when it is not this one (B21e, board frame 15.13).
      const place = far ? null : cardPlace(map, card);
      if (place) {
        const tag = canvasForElement(document, 'span', { class: 'canvas-machine', 'data-runs-on': place.machine, title: runsOnText(language, place.machine) });
        tag.append(icon(document, 'devices'), document.createTextNode(place.machine));
        button.append(tag);
      }
    }
    for (const side of ['R', 'L', 'T', 'B']) button.append(canvasForElement(document, 'i', { class: 'canvas-ring', 'data-side': side, 'data-ring': side, 'aria-hidden': true }));
    // A pointer is handled by the controller; a click with no pointer behind it, from the keyboard or an assistive tool, opens the card.
    button.addEventListener('click', event => {
      if (event?.detail > 0 || map.gesture?.dragging || map.dragEndedAt && Date.now() - map.dragEndedAt < 250) return;
      selectOne(map, card.id, event?.shiftKey);
      refresh(map);
      if (card.kind === 'agent') map.onSelect?.(card.id);
      else map.onOpenCard?.(card.ref);
    });
    dom.cards.set(card.ref, button);
    layer.append(button);
    if (toolsCard?.ref === card.ref) layer.append(buildTools());
  }
  if (map.refit) {
    map.refit = false;
    (document.defaultView?.setTimeout ?? setTimeout)(() => { if (!map.disposed && map.autoFit && map.host?.isConnected !== false && !map.gesture) controller.fit(hostRect(map.host)); }, 0);
  }
  dom.overlayLayer = canvasForElement(document, 'div', { class: 'canvas-overlay', 'aria-hidden': true });
  layer.append(dom.overlayLayer);
  // Several cards picked: how many, and what can be done with all of them.
  const picked = model.cards.filter(card => map.selection.has(card.id));
  if (picked.length > 1 && !map.gesture?.dragging && !editing) {
    const x1 = Math.min(...picked.map(card => card.box.x)), x2 = Math.max(...picked.map(card => card.box.x + card.box.w)), y1 = Math.min(...picked.map(card => card.box.y));
    const bar = canvasForElement(document, 'div', { class: 'canvas-selbar', role: 'toolbar', 'data-canvas-ui': 'selection', 'data-selection-count': picked.length,
      'aria-label': startText(language, 'mapSelected', { count: picked.length }) });
    Object.assign(bar.style, { left: `${(x1 + x2) / 2}px`, top: `${y1}px` });
    bar.setAttribute('data-anchor-bottom', String(Math.max(...picked.map(card => card.box.y + card.box.h))));
    bar.append(canvasForElement(document, 'span', {}, startText(language, 'mapSelected', { count: picked.length })));
    const tool = (action, glyph, label, run) => {
      const button = canvasForElement(document, 'button', { type: 'button', class: 'canvas-tool', 'data-action': action, 'data-focus-key': `selection:${action}` });
      button.append(icon(document, glyph), canvasForElement(document, 'span', {}, label));
      button.addEventListener('click', event => run(event, button));
      bar.append(button);
    };
    const words = key => startText(language, key);
    if (picked.some(card => card.kind === 'agent')) tool('canvas-message', 'chats', words('mapMessage'), () => controller.messageSelection());
    if (picked.some(card => card.kind === 'agent')) tool('canvas-move', 'move', words('mapMove'), (_event, button) => {
      const box = button.getBoundingClientRect?.();
      controller.moveSelection(box ? { x: box.left, y: box.bottom + 6 } : null);
    });
    tool('canvas-delete', 'close', words('mapDelete'), () => controller.deleteSelection());
    layer.append(bar);
  }
  const controls = canvasForElement(document, 'div', { class: 'map-zoom', role: 'group', 'aria-label': labels.zoom ?? t('finalZoom'), 'data-canvas-ui': 'zoom' });
  const rect = hostRect(host), center = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
  for (const [action, label, run] of [
    ['zoom-out', labels.zoomOut ?? t('finalZoomOut'), () => wheelZoom(map, { ...center, deltaY: 1 }, rect)],
    ['zoom-reset', `${Math.round(zoom * 100)}%`, () => resetZoom(map, center, rect)],
    ['zoom-in', labels.zoomIn ?? t('finalZoomIn'), () => wheelZoom(map, { ...center, deltaY: -1 }, rect)],
    ['fit-map', labels.fit ?? t('finalFit'), () => fitMap(map)],
  ]) {
    // Minus, plus and Fit are icons of one square size, named on hover, so the bar keeps one rhythm in every language;
    // the percentage is the one word in it.
    const glyph = { 'zoom-out': 'minus', 'zoom-in': 'plus', 'fit-map': 'focus' }[action];
    const button = canvasForElement(document, 'button', { type: 'button', class: 'map-zoom-button', 'data-action': action, 'aria-label': label,
      ...(glyph ? { title: label } : {}) }, glyph ? null : label);
    if (glyph) button.append(icon(document, glyph));
    button.addEventListener('click', () => { run(); refresh(map); }); controls.append(button);
  }
  const empty = canvasForElement(document, 'div', { class: 'canvas-empty' });
  if (!model.cards.length) {
    const mark = canvasForElement(document, 'span', { class: 'canvas-empty-mark', 'aria-hidden': true }); mark.append(icon(document, 'map'));
    // The Map says its one line only (board 3-1): "Projects appear here."; the hint about the right click is not drawn.
    empty.append(mark, canvasForElement(document, 'p', {}, t('canvasEmpty')));
  }
  const chrome = [svg, layer, empty, controls];
  if (state.notice) chrome.push(canvasForElement(document, 'p', { class: 'canvas-notice', role: 'status', 'data-canvas-ui': 'notice', 'data-canvas-notice': state.notice.key }, state.notice.message));
  // Taking the old drawing away, and giving the focus to the new field, must not look like the person leaving the field.
  state.rendering = true;
  try { host.replaceChildren(...chrome); } finally { if (!editing) state.rendering = false; }
  map.canvasDom = dom;
  drawOverlay(map, dom, model);
  placeFloating(map, host);
  if (!host.boundCanvas) {
    host.boundCanvas = true;
    // The canvas takes the focus itself, so Space, Fit and the arrow keys reach it after a click on empty ground.
    host.setAttribute('tabindex', '0');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave', 'keydown', 'keyup', 'contextmenu', 'dblclick', 'wheel', 'focusin', 'focusout'])
      host.addEventListener(type, event => { if (map.onCanvasInput) map.onCanvasInput(type, event); else map.controller.input(type, event); });
  }
  const field = host.querySelector?.('[data-canvas-editor]');
  if (field && editing) {
    try { field.focus?.(); if (editing.fresh) field.select?.(); else field.setSelectionRange?.(field.value.length, field.value.length); } finally { state.rendering = false; }
  } else state.rendering = false;
  animateCanvas(map, morphing || pulses.length > 0);
  return model.cards.map(card => card.id);
}

// A card that is not an agent is placed under `cards`, by its typed reference; an agent under `nodes`, by its unit id.
const CARD_REF = /^(?:repository|board|note):/;
const slotOf = (id) => CARD_REF.test(id) ? 'cards' : 'nodes';

export function queueLayoutPatch(map, id, position) {
  const previous = map.pending.get(id);
  map.editGeneration += 1;
  const saved = map.authoritative?.layout?.[slotOf(id)]?.[id] ?? map.positions[id] ?? position;
  map.pending.set(id, {
    position: { x: position.x, y: position.y },
    generation: map.editGeneration,
    base: previous?.base ?? { x: saved.x, y: saved.y },
  });
}

// A frame's place and whether it is collapsed travel together; edits to the same frame merge.
export function queueGroupPatch(map, key, patch) {
  map.editGeneration += 1;
  map.pendingGroups.set(key, { position: { ...map.pendingGroups.get(key)?.position, ...patch }, generation: map.editGeneration });
}

export function toggleCollapsed(map, id) {
  const key = `cluster:${id}`, collapsed = map.saved.groups[key]?.collapsed !== true;
  map.saved.groups[key] = { ...map.saved.groups[key], collapsed };
  if (map.persist) { queueGroupPatch(map, key, { collapsed }); flushLayout(map); }
  settlePositions(map);
  refresh(map);
  return collapsed;
}

export function isCollapsed(map, id) {
  return map.saved?.groups?.[`cluster:${id}`]?.collapsed === true;
}

// A failed save is tried again by itself, a little later, before the person is told about it.
function scheduleQuietRetry(map) {
  const delay = map.retryDelays?.[map.quietRetries];
  if (delay === undefined || map.disposed) return false;
  map.quietRetries += 1;
  clearTimeout(map.quietTimer);
  map.quietTimer = setTimeout(() => {
    map.quietTimer = null;
    if (map.disposed) return;
    flushLayout(map, true).catch(() => {});
  }, delay);
  map.quietTimer.unref?.();
  return true;
}

// A retry sends the very same operation again, so a save whose answer was lost is never applied twice.
export async function flushLayout(map, retry = false) {
  const again = retry && map.retryOperation && map.retryBatch ? map.retryBatch : null;
  if (map.inFlight || map.refreshing || (!again && map.pending.size === 0 && map.pendingGroups.size === 0)) return;
  const batch = again ? again.nodes : new Map(map.pending), groupBatch = again ? again.groups : new Map(map.pendingGroups);
  for (const edit of batch.values()) edit.needsRetry = false;
  let operation = map.retryOperation;
  if (!again) {
    const body = { expectedRevision: map.authoritative.revision };
    const agents = [...batch].filter(([id]) => slotOf(id) === 'nodes'), cards = [...batch].filter(([id]) => slotOf(id) === 'cards');
    if (agents.length) body.nodes = Object.fromEntries(agents.map(([id, edit]) => [id, edit.position]));
    if (cards.length) body.cards = Object.fromEntries(cards.map(([id, edit]) => [id, edit.position]));
    if (groupBatch.size) body.groups = Object.fromEntries([...groupBatch].map(([key, edit]) => [key, edit.position]));
    operation = makeOperation(map, "PATCH", "/layout", body);
  }
  const observedAtDispatch = map.layoutObservationGeneration;
  let groupFollow = false;
  map.inFlight = operation;
  map.persistState = map.quietRetries > 0 ? "retrying" : "saving";
  map.onPersist?.();
  try {
    const result = await callApi(map, operation);
    if (map.layoutObservationGeneration === observedAtDispatch) {
      map.authoritative = result.data;
      map.layoutObservationGeneration += 1;
    } else {
      const refreshed = await refreshCurrentLayout(map);
      if (!refreshed) return;
    }
    for (const [id, edit] of batch) {
      if (map.pending.get(id)?.generation === edit.generation) map.pending.delete(id);
    }
    for (const [key, edit] of groupBatch) {
      if (map.pendingGroups.get(key)?.generation === edit.generation) map.pendingGroups.delete(key);
    }
    renderPositions(map, overlay(map.authoritative.layout.nodes, map.pending));
    map.persistState = "saved";
    map.retryOperation = null;
    map.retryBatch = null;
    map.quietRetries = 0;
    map.groupRetried = false;
    groupFollow = map.pendingGroups.size > 0;
  } catch (error) {
    if (error?.code === "revision_conflict") {
      await reconcileLayoutConflict(map, batch);
      groupFollow = groupBatch.size > 0 && !map.groupRetried;
      map.groupRetried = true;
    } else { map.retryOperation = operation; map.retryBatch = { nodes: batch, groups: groupBatch }; }
    map.persistState = map.retryOperation ? (scheduleQuietRetry(map) ? "retrying" : "error") : "saved";
  } finally {
    map.inFlight = null;
    map.onPersist?.();
  }
  const followUp = !map.layoutConflict && !map.retryOperation
    && ([...map.pending.values()].some((edit) => edit.needsRetry || !edit.retried) || groupFollow);
  if (followUp) await flushLayout(map);
}

export function applyRemoteLayout(map, event) {
  const cursor = String(event?.id ?? "");
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9]+)$/.exec(cursor);
  if (!match || !event?.envelope?.data?.layout) return false;
  if (map.serviceId && map.serviceId !== match[1]) return false;
  if (map.layoutCursor && !isAfterCursor(cursor, map.layoutCursor)) return false;
  map.serviceId = match[1];
  map.layoutCursor = cursor;
  map.layoutObservationGeneration += 1;
  if (map.refreshing || map.inFlight) {
    map.layoutBuffer.push(event);
    return true;
  }
  map.authoritative = event.envelope.data;
  renderPositions(map, overlay(map.authoritative.layout.nodes, map.pending));
  return true;
}

export async function refreshCurrentLayout(map) {
  const ticket = ++map.refreshTicket;
  const observed = map.layoutObservationGeneration;
  map.refreshing = true;
  try {
    const result = await callApi(map, makeOperation(map, "GET", "/layout"));
    if (map.refreshTicket !== ticket || map.layoutObservationGeneration !== observed) {
      const newer = map.layoutBuffer.shift();
      if (newer) map.authoritative = newer.envelope.data;
      if (map.layoutBuffer.length && map.refreshTicket === ticket) queueMicrotask(() => refreshCurrentLayout(map));
      return false;
    }
    map.authoritative = result.data;
    return true;
  } finally {
    if (map.refreshTicket === ticket) map.refreshing = false;
  }
}

// The button after the quiet tries are spent: send every edit that is still waiting. A failure shows at once.
export async function retrySavedLayout(map) {
  if (!map.retryOperation && map.pending.size === 0 && map.pendingGroups.size === 0) return null;
  clearTimeout(map.quietTimer);
  map.quietRetries = map.retryDelays?.length ?? 0;
  return flushLayout(map, true);
}

export function keepLocalPosition(map, id) {
  const edit = map.pending.get(id);
  if (!edit) return;
  map.editGeneration += 1;
  map.pending.set(id, { ...edit, generation: map.editGeneration });
  if (map.layoutConflict?.ids) map.layoutConflict.ids = map.layoutConflict.ids.filter((item) => item !== id);
  if (!map.layoutConflict?.ids?.length) map.layoutConflict = null;
  return flushLayout(map);
}

export function useIncomingPosition(map, id) {
  const incoming = map.authoritative?.layout?.[slotOf(id)]?.[id];
  if (incoming) map.positions[id] = { x: incoming.x, y: incoming.y };
  map.pending.delete(id);
  if (map.layoutConflict?.ids) map.layoutConflict.ids = map.layoutConflict.ids.filter((item) => item !== id);
  if (!map.layoutConflict?.ids?.length) map.layoutConflict = null;
  refresh(map);
}

async function reconcileLayoutConflict(map, batch) {
  const observed = map.layoutObservationGeneration;
  const result = await callApi(map, makeOperation(map, "GET", "/layout"));
  if (map.layoutObservationGeneration !== observed) {
    await refreshCurrentLayout(map);
    return;
  }
  const remote = result.data;
  map.authoritative = remote;
  const conflicts = [];
  for (const [id, edit] of batch) {
    const incoming = remote.layout?.[slotOf(id)]?.[id];
    const same = incoming && incoming.x === edit.base.x && incoming.y === edit.base.y;
    const current = map.pending.get(id);
    if (incoming && incoming.x === edit.position.x && incoming.y === edit.position.y) {
      if (current?.generation === edit.generation) map.pending.delete(id);
      continue;
    }
    const unchanged = !incoming || same;
    if (unchanged && !edit.retried && !(current && current.generation > edit.generation)) {
      map.pending.set(id, {
        position: { ...edit.position },
        generation: edit.generation,
        base: edit.base,
        retried: true,
        needsRetry: true,
      });
    } else if (!unchanged) conflicts.push(id);
  }
  renderPositions(map, overlay(remote.layout.nodes, map.pending));
  map.layoutConflict = conflicts.length ? { ids: conflicts, remote } : null;
}

function overlay(nodes, pending, slot = null) {
  const next = { ...(nodes ?? {}) };
  for (const [id, edit] of pending) if (!slot || slotOf(id) === slot) next[id] = { ...edit.position };
  return next;
}

function overlayGroups(groups, pending) {
  const next = { ...(groups ?? {}) };
  for (const [key, edit] of pending) next[key] = { ...next[key], ...edit.position };
  return next;
}

function renderPositions(map, nodes) {
  const agents = Object.fromEntries(Object.entries(nodes ?? {}).filter(([id]) => slotOf(id) === 'nodes'));
  const cards = overlay(map.authoritative?.layout?.cards ?? map.saved?.cards, map.pending, 'cards');
  // A card the person is holding stays under the pointer: what arrives from elsewhere waits for the drop.
  const held = new Set(map.gesture?.dragging ? map.gesture.ids ?? [] : []);
  for (const [id, point] of Object.entries({ ...agents, ...cards })) {
    if (held.has(id)) continue;
    if (map.pending.has(id)) map.positions[id] = { ...map.pending.get(id).position };
    else map.positions[id] = { x: point.x, y: point.y };
  }
  // The places and frames the person chose are what the layout is settled from.
  const frames = map.gesture?.kind === 'frame' && map.gesture.dragging ? map.saved?.frames : map.authoritative?.layout?.frames ?? map.saved?.frames;
  map.saved = { ...map.saved, nodes: agents, cards, ...(frames ? { frames } : {}), groups: overlayGroups(map.authoritative?.layout?.groups ?? map.saved?.groups, map.pendingGroups) };
  settlePositions(map);
  refresh(map);
}

function makeOperation(map, method, path, body) {
  if (map.api?.createOperation) return map.api.createOperation(method, path, body);
  return createOperation({ method, path, body });
}

function callApi(map, operation) {
  if (map.transport) return map.transport(operation);
  return apiRequest(map.api, operation.method, operation.path, { operation });
}
