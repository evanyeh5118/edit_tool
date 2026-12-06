export const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function button(text, click, disabled = false) {
  const node = el('button', text);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', click);
  return node;
}

export function review(title, content, acceptLabel, validate = () => true) {
  const dialog = el('dialog', undefined, 'graph-dialog');
  const heading = el('h2', title);
  heading.id = 'graph-dialog-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const actions = el('div', undefined, 'dialog-actions');
  const cancel = button('Cancel', () => dialog.close());
  cancel.autofocus = true;
  const accept = button(acceptLabel, () => { if (validate()) dialog.close('apply'); });
  accept.className = 'primary';
  actions.append(cancel, accept);
  dialog.append(heading, content, actions);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'apply');
    }, { once: true });
    dialog.showModal();
  });
}

const NODE_WIDTH = 126, NODE_HEIGHT = 62, COLUMN = 148, LEVEL = 108, PAD = 18;
const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const coord = n => clamp(Math.round(n), 0, 24000);

function wireRoute(parent, child) {
  const dx = child.x - parent.x, dy = child.y - parent.y;
  const horizontal = Math.abs(dx) / NODE_WIDTH > Math.abs(dy) / NODE_HEIGHT;
  const direction = Math.sign((horizontal ? dx : dy) || 1);
  const ox = horizontal ? direction * NODE_WIDTH / 2 : 0;
  const oy = horizontal ? 0 : direction * NODE_HEIGHT / 2;
  const sx = parent.x + ox, sy = parent.y + NODE_HEIGHT / 2 + oy;
  const ex = child.x - ox, ey = child.y + NODE_HEIGHT / 2 - oy;
  const mx = (sx + ex) / 2, my = (sy + ey) / 2;
  return { sx, sy, ex, ey, path: horizontal ? `M${sx} ${sy} C${mx} ${sy} ${mx} ${ey} ${ex} ${ey}`
    : `M${sx} ${sy} C${sx} ${my} ${ex} ${my} ${ex} ${ey}` };
}

function trackDrag(item, start, move, finish) {
  let drag;
  item.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    const data = start(event);
    if (!data) return;
    drag = { data, x: event.clientX, y: event.clientY, moved: false };
    item.setPointerCapture(event.pointerId);
  });
  item.addEventListener('pointermove', event => {
    if (!drag) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    move(event, drag.data, dx, dy);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) item.addEventListener(type, event => {
    if (!drag) return;
    const { data, moved } = drag;
    drag = undefined;
    if (moved) finish(data, event.type === 'pointerup');
  });
}

function layout(state, collapsed) {
  const children = new Map();
  for (const module of state.modules) {
    if (module.unlinked) continue;
    if (!children.has(module.parent_id)) children.set(module.parent_id, []);
    children.get(module.parent_id).push(module);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.position - b.position);
  const nodes = [], links = [];
  let leaves = 0, maxDepth = 0;
  function visit(module, depth, order, parent) {
    const items = children.get(module.id) ?? [];
    const node = { module, order, hasChildren: !!items.length, y: PAD + depth * LEVEL };
    nodes.push(node);
    maxDepth = Math.max(maxDepth, depth);
    if (parent) links.push([parent, node]);
    if (!items.length || collapsed.has(module.id)) node.x = PAD + NODE_WIDTH / 2 + leaves++ * COLUMN;
    else {
      const placed = items.map(child => visit(child, depth + 1, [...order, child.position + 1], node));
      node.x = (placed[0].x + placed.at(-1).x) / 2;
    }
    return node;
  }
  visit({ id: state.rootId, title: 'Manuscript' }, 0, [], null);
  return { nodes, links, width: PAD * 2 + NODE_WIDTH + Math.max(0, leaves - 1) * COLUMN, height: PAD * 2 + maxDepth * LEVEL + NODE_HEIGHT };
}

export const versionLabel = version => version.label ?? `V${version.ordinal}`;

const placementLabel = module => module.unlinked ? 'Link to Manuscript…' : 'Move…';

async function chooseModuleName() {
  const label = el('label', 'Module name', 'graph-field');
  const input = el('input');
  input.required = true;
  input.maxLength = 255;
  label.append(input);
  input.addEventListener('input', () => input.setCustomValidity(''));
  const accepted = await review('New Module', label, 'Create Module', () => {
    input.setCustomValidity(input.value.trim() ? '' : 'Enter a module name.');
    return input.reportValidity();
  });
  if (accepted) return input.value.trim();
}

async function choosePlacement(state, module, targetId) {
  const linked = layout(state, new Set()).nodes;
  const branch = new Set([module.id]);
  for (const { module: item } of linked) if (branch.has(item.parent_id)) branch.add(item.id);
  const names = new Map(linked.map(({ module: item, order }) => [item.id, order.length ? `${order.join('.')} · ${item.title}` : item.title]));
  const content = el('div');
  function selectField(label) {
    const field = el('label', label, 'graph-field');
    const select = el('select');
    field.append(select);
    content.append(field);
    return select;
  }
  function option(select, value, label) {
    const item = el('option', label);
    item.value = value;
    select.append(item);
  }
  const target = selectField('Target module');
  for (const [id, label] of names) if (!branch.has(id)) option(target, id, label);
  if (targetId) target.value = targetId;
  const relation = selectField('Placement');
  option(relation, 'child', 'As Child');
  option(relation, 'before', 'Before');
  option(relation, 'after', 'After');
  const index = selectField('Child position');
  const preview = el('p', undefined, 'graph-note');
  preview.setAttribute('aria-live', 'polite');
  content.append(preview, el('p', 'Only saved active text is used. Place body text before the closing LaTeX (split it into its own module if needed).', 'graph-note'));

  function update(resetIndex = false) {
    const anchor = state.modules.find(item => item.id === target.value);
    for (const item of relation.options) item.disabled = !anchor && item.value !== 'child';
    if (!anchor) relation.value = 'child';
    const child = relation.value === 'child';
    const parent = child ? target.value : anchor.parent_id;
    const siblings = state.modules.filter(item => item.parent_id === parent && item.id !== module.id).sort((a, b) => a.position - b.position);
    index.parentElement.hidden = !child;
    if (child && resetIndex) {
      index.replaceChildren();
      siblings.forEach((item, slot) => option(index, slot, `${slot + 1} · Before ${item.title}`));
      option(index, siblings.length, `${siblings.length + 1} · ${siblings.length ? 'After last child' : 'First child'}`);
      index.value = siblings.length;
    }
    const slot = child ? Number(index.value) : siblings.findIndex(item => item.id === anchor.id) + Number(relation.value === 'after');
    siblings.splice(slot, 0, module);
    preview.textContent = `Resulting order under ${names.get(parent)}: ${siblings.map(item => item.title).join(' → ')}`;
  }
  for (const select of [target, relation]) select.addEventListener('change', () => update(true));
  index.addEventListener('change', () => update());
  update(true);
  const accepted = await review(`${module.unlinked ? 'Link' : 'Move'} ${module.title}`, content, module.unlinked ? 'Link Module' : 'Move Module');
  if (accepted) return { target: target.value, relation: relation.value, index: Number(index.value), revision: state.placementRevision };
}

export function createGraphPanel({ api, checked, current, selection, openNode, createGraphModule, placeGraphModule, resetGraph, undoStructure, syncManuscript, hasOriginalDraft, transact, onState }) {
  const body = document.getElementById('graph-body');
  let request = 0;
  let target;
  let viewport;
  const run = action => void transact(action);

  function render({ reveal = false, focus } = {}) {
    if (viewport && target) target.mapScroll = [viewport.scrollLeft, viewport.scrollTop];
    viewport = undefined;
    body.replaceChildren();
    if (!target) { body.append(el('p', 'Open a saved LaTeX file to work with its graph.')); return; }
    const state = target.state;
    if (state === undefined) { body.append(el('p', 'Loading graph…')); return; }
    if (state instanceof Error) { body.append(el('p', state.message), button('Retry', () => refresh(true))); return; }
    if (state.sync?.status === 'pending') {
      body.append(el('p', `Sync pending: ${state.sync.reason}`, 'graph-note'));
    } else if (state.sync?.status === 'synced') body.append(el('p', 'Synced to the original .tex file.', 'graph-note'));
    const doc = target;
    const selected = selection();
    if (reveal) {
      const byId = new Map(state.modules.map(module => [module.id, module]));
      for (let parent = byId.get(selected)?.parent_id; parent; parent = byId.get(parent)?.parent_id) doc.collapsed.delete(parent);
    }
    const create = point => run(async () => {
      const name = await chooseModuleName();
      if (name) await createGraphModule(doc, name, point);
    });
    const place = (module, targetId) => run(async () => {
      const placement = await choosePlacement(state, module, targetId);
      if (placement) await placeGraphModule(doc, module, { ...placement, positions: canvasPositions() });
    });
    const menu = el('div', undefined, 'graph-popup');
    menu.setAttribute('popover', 'auto');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Graph context actions');
    body.append(menu);
    function context(event, module, point) {
      event.preventDefault();
      event.stopPropagation();
      menu.replaceChildren(button('New Module…', () => { menu.hidePopover(); create(point); }));
      if (module) menu.append(button(placementLabel(module), () => { menu.hidePopover(); place(module); }));
      menu.showPopover();
      const x = event.clientX || event.target.getBoundingClientRect().left;
      const y = event.clientY || event.target.getBoundingClientRect().bottom;
      menu.style.left = `${Math.max(0, Math.min(x, innerWidth - menu.offsetWidth))}px`;
      menu.style.top = `${Math.max(0, Math.min(y, innerHeight - menu.offsetHeight))}px`;
      menu.firstElementChild.focus({ preventScroll: true });
    }
    const actions = el('div', undefined, 'graph-actions graph-map-toolbar');
    actions.append(button('Refresh graph', () => refresh(true)), button('New Module…', () => create()),
      button('Reset Graph', () => run(() => resetGraph(doc)), state.modules.filter(item => !item.unlinked).length === 1));
    const picked = state.modules.find(module => module.id === selected);
    if (picked) actions.append(button(placementLabel(picked), () => place(picked)));
    if (state.sync?.retryable) actions.append(button('Sync Manuscript', () => run(() => syncManuscript(doc))));
    if (state.structureUndo) {
      const undo = button('Undo Last Structure Change', () => run(() => undoStructure(doc)), state.structureUndo.blocked);
      if (state.structureUndo.blocked) undo.title = 'Newer saved graph edits prevent undo.';
      actions.append(undo);
    }
    if (doc.collapsed.size) actions.append(button('Expand all', () => { doc.collapsed.clear(); render({ reveal: true }); }));
    const zoomOut = button('−', () => zoomBy(1 / 1.2));
    const zoomIn = button('+', () => zoomBy(1.2));
    const zoomReset = button('', () => zoomBy(1 / scale));
    zoomOut.setAttribute('aria-label', 'Zoom graph out');
    zoomIn.setAttribute('aria-label', 'Zoom graph in');
    actions.append(zoomOut, zoomReset, zoomIn);
    const hint = el('p', 'Drag blocks to arrange them. Drag a module’s connector onto another block to link it.', 'graph-note graph-link-hint');
    hint.setAttribute('aria-live', 'polite');
    const idleHint = hint.textContent;
    body.append(actions, hint);
    const { nodes, links, width: treeWidth, height: treeHeight } = layout(state, doc.collapsed);
    const unlinked = state.modules.filter(module => module.unlinked);
    const columns = Math.max(1, Math.floor((body.clientWidth - 50) / COLUMN));
    const laneTop = treeHeight + 10, laneHeader = 36;
    const width = Math.max(treeWidth, unlinked.length ? PAD * 2 + NODE_WIDTH + (Math.min(columns, unlinked.length) - 1) * COLUMN : 0);
    const height = unlinked.length ? laneTop + laneHeader + Math.ceil(unlinked.length / columns) * (NODE_HEIGHT + PAD) : treeHeight;
    unlinked.forEach((module, i) => nodes.push({ module, x: PAD + NODE_WIDTH / 2 + (i % columns) * COLUMN,
      y: laneTop + laneHeader + Math.floor(i / columns) * (NODE_HEIGHT + PAD) }));
    for (const node of nodes) {
      const saved = state.positions?.[node.module.id];
      if (saved) { node.x = saved.x + NODE_WIDTH / 2; node.y = saved.y; }
    }
    function canvasPositions() {
      return nodes.map(({ module, x, y }) => ({ module: module.id, x: coord(x - NODE_WIDTH / 2), y: coord(y) }));
    }
    const view = viewport = el('div', undefined, 'graph-viewport');
    view.tabIndex = 0;
    view.setAttribute('role', 'group');
    view.setAttribute('aria-label', 'Module blocks');
    const surface = el('div', undefined, 'graph-surface');
    const map = el('div', undefined, 'graph-map');
    let scale = doc.mapScale ?? 1;
    const wires = svg('svg'), hits = svg('svg');
    wires.setAttribute('aria-hidden', 'true');
    hits.setAttribute('aria-hidden', 'true');
    wires.classList.add('graph-wires');
    hits.classList.add('graph-wire-hits');
    function sizeCanvas() {
      const w = Math.max(width, ...nodes.map(node => node.x + NODE_WIDTH / 2 + PAD)) + 240;
      const h = Math.max(height, ...nodes.map(node => node.y + NODE_HEIGHT + PAD)) + 180;
      map.style.width = `${w}px`;
      map.style.height = `${h}px`;
      map.style.transform = `scale(${scale})`;
      surface.style.width = `${Math.ceil(w * scale)}px`;
      surface.style.height = `${Math.ceil(h * scale)}px`;
      for (const layer of [wires, hits]) {
        layer.setAttribute('width', w);
        layer.setAttribute('height', h);
      }
      zoomReset.textContent = `${Math.round(scale * 100)}%`;
      zoomReset.setAttribute('aria-label', `Reset graph zoom (${zoomReset.textContent})`);
    }
    function zoomBy(factor, clientX, clientY) {
      const bounds = view.getBoundingClientRect();
      const x = clientX === undefined ? view.clientWidth / 2 : clientX - bounds.left;
      const y = clientY === undefined ? view.clientHeight / 2 : clientY - bounds.top;
      const prior = scale;
      const left = view.scrollLeft, top = view.scrollTop;
      scale = doc.mapScale = clamp(scale * factor, 0.35, 2.5);
      sizeCanvas();
      view.scrollLeft = (left + x) * scale / prior - x;
      view.scrollTop = (top + y) * scale / prior - y;
    }
    function canvasPoint(event) {
      const rect = map.getBoundingClientRect();
      return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
    }
    function spawnPoint(event) {
      const { x, y } = canvasPoint(event);
      return { x: coord(x - NODE_WIDTH / 2), y: coord(y - NODE_HEIGHT / 2) };
    }
    view.addEventListener('contextmenu', event => context(event, undefined, spawnPoint(event)));
    view.addEventListener('dblclick', event => {
      if (!event.target.closest('button, .graph-wire-hit')) create(spawnPoint(event));
    });
    view.addEventListener('wheel', event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      zoomBy(Math.exp(clamp(-event.deltaY, -150, 150) / 300), event.clientX, event.clientY);
    }, { passive: false });
    let space = false;
    view.addEventListener('keydown', event => {
      if (event.code === 'Space' && event.target === view) { event.preventDefault(); space = true; }
    });
    view.addEventListener('keyup', event => { if (event.code === 'Space') space = false; });
    view.addEventListener('blur', () => { space = false; });
    trackDrag(view, event => {
      if (event.button !== 1 && !(event.button === 0 && space && !event.target.closest('button'))) return;
      event.preventDefault();
      return { x: view.scrollLeft, y: view.scrollTop };
    }, (_event, from, dx, dy) => {
      view.classList.add('graph-panning');
      view.scrollLeft = from.x - dx;
      view.scrollTop = from.y - dy;
    }, () => view.classList.remove('graph-panning'));
    const wireUpdates = [];
    for (const [parent, child] of links) {
      const path = svg('path'), hit = svg('path');
      hit.classList.add('graph-wire-hit');
      hit.dataset.child = child.module.id;
      hit.addEventListener('contextmenu', event => context(event, child.module));
      hit.addEventListener('click', () => { doc.selectedWire = child.module.id; render({ focus: 'wire' }); });
      if (child.module.id === selected || child.module.id === doc.selectedWire) path.classList.add('graph-wire-selected');
      wires.append(path);
      hits.append(hit);
      wireUpdates.push({ parent, child, path, hit });
    }
    const lead = svg('line');
    lead.classList.add('graph-connection-preview');
    lead.setAttribute('visibility', 'hidden');
    wires.append(lead);
    map.append(wires, hits);
    const lane = el('section', undefined, 'graph-unlinked-layer');
    if (unlinked.length) {
      lane.setAttribute('aria-label', 'Unlinked Modules');
      map.append(lane);
    }

    const byId = new Map(state.modules.map(module => [module.id, module]));
    const targetButtons = new Map();
    const handles = new Map();
    let picking;
    function canConnect(module, targetId) {
      if (!targetId || byId.get(targetId)?.unlinked) return false;
      for (let id = targetId; id; id = byId.get(id)?.parent_id) if (id === module.id) return false;
      return true;
    }
    function pick(module) {
      picking = module;
      hint.textContent = module ? `Choose a target block for ${module.title}. Press Esc to cancel.` : idleHint;
      for (const [id, item] of targetButtons) item.classList.toggle('graph-target-ready', !!module && canConnect(module, id));
      for (const [id, handle] of handles) handle.setAttribute('aria-pressed', String(module?.id === id));
    }
    viewport.addEventListener('keydown', event => {
      if (event.key === 'Escape' && picking) {
        event.preventDefault();
        handles.get(picking.id)?.focus();
        pick();
      }
    });
    function connector(block, module, wire) {
      let drag, skipClick = false;
      const label = module.unlinked ? `Link ${module.title}` : `Move ${module.title}`;
      const handle = button('↗', () => {
        if (skipClick) { skipClick = false; return; }
        pick(picking?.id === module.id ? undefined : module);
      });
      handle.className = wire ? 'graph-connector graph-wire-end' : 'graph-connector';
      handle.title = `${label}: drag or click to choose a target`;
      handle.setAttribute('aria-label', wire ? `Reconnect wire to ${module.title}` : `${label} on canvas`);
      if (!wire) {
        handle.setAttribute('aria-pressed', 'false');
        handles.set(module.id, handle);
      }
      block.append(handle);
      handle.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0) return;
        skipClick = false;
        drag = { startX: event.clientX, startY: event.clientY };
        handle.setPointerCapture(event.pointerId);
      });
      function hoverTarget(event) {
        const item = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-graph-target]');
        return item && map.contains(item) && canConnect(module, item.dataset.graphTarget) ? item : undefined;
      }
      handle.addEventListener('pointermove', event => {
        if (!drag) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
        if (!drag.moved) pick();
        drag.moved = true;
        const from = handle.getBoundingClientRect();
        const route = wire && wireRoute(wire.parent, wire.child);
        const start = route ? { x: route.ex, y: route.ey }
          : canvasPoint({ clientX: from.left + from.width / 2, clientY: from.top + from.height / 2 });
        const end = canvasPoint(event);
        lead.setAttribute('x1', start.x);
        lead.setAttribute('y1', start.y);
        lead.setAttribute('x2', end.x);
        lead.setAttribute('y2', end.y);
        lead.setAttribute('visibility', 'visible');
        drag.hover?.classList.remove('graph-target-hover');
        drag.hover = hoverTarget(event);
        drag.hover?.classList.add('graph-target-hover');
      });
      function endDrag(event) {
        if (!drag) return;
        const drop = drag.moved && event.type === 'pointerup' && hoverTarget(event);
        skipClick = drag.moved && event.type === 'pointerup';
        if (skipClick) setTimeout(() => { skipClick = false; }, 0);
        drag.hover?.classList.remove('graph-target-hover');
        drag = undefined;
        lead.setAttribute('visibility', 'hidden');
        if (drop) place(module, drop.dataset.graphTarget);
      }
      for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(event, endDrag);
      return handle;
    }
    let focusButton;
    const selectedWire = wireUpdates.find(wire => wire.child.module.id === doc.selectedWire);
    if (selectedWire) {
      selectedWire.handle = connector(map, selectedWire.child.module, selectedWire);
      selectedWire.handle.textContent = '';
      if (focus === 'wire') focusButton = selectedWire.handle;
    }
    function updateWires() {
      for (const { parent, child, path, hit, handle } of wireUpdates) {
        const route = wireRoute(parent, child);
        path.setAttribute('d', route.path);
        hit.setAttribute('d', route.path);
        if (handle) {
          handle.style.left = `${route.sx}px`;
          handle.style.top = `${route.sy}px`;
        }
      }
    }

    let selectedNode;
    for (const node of nodes) {
      const { module, order, hasChildren } = node;
      const block = el('div', undefined, 'graph-block');
      function drawBlock() {
        block.style.left = `${node.x - NODE_WIDTH / 2}px`;
        block.style.top = `${node.y}px`;
      }
      drawBlock();
      let skipClick = false;
      const item = button('', () => {
        if (skipClick) { skipClick = false; return; }
        if (!picking) {
          doc.selectedWire = undefined;
          return run(() => openNode(doc, module));
        }
        if (!canConnect(picking, module.id)) return;
        const source = picking;
        pick();
        place(source, module.id);
      });
      const isRoot = module.id === state.rootId;
      item.className = isRoot ? 'graph-node graph-root' : 'graph-node';
      if (!isRoot) item.dataset.module = module.id;
      if (module.unlinked) item.classList.add('graph-node-unlinked');
      else {
        item.dataset.graphTarget = module.id;
        targetButtons.set(module.id, item);
      }
      item.addEventListener('contextmenu', event => context(event, isRoot ? undefined : module));
      item.setAttribute('aria-pressed', String(module.id === selected));
      if (module.id === selected) selectedNode = node;
      trackDrag(item, event => {
        if (event.button !== 0 || picking || space) return;
        return { x: node.x, y: node.y, left: view.scrollLeft, top: view.scrollTop };
      }, (_event, from, dx, dy) => {
        block.classList.add('graph-dragging');
        node.x = coord(from.x - NODE_WIDTH / 2 + (dx + view.scrollLeft - from.left) / scale) + NODE_WIDTH / 2;
        node.y = coord(from.y + (dy + view.scrollTop - from.top) / scale);
        drawBlock();
        updateWires();
        sizeCanvas();
      }, (from, committed) => {
        block.classList.remove('graph-dragging');
        skipClick = true;
        setTimeout(() => { skipClick = false; }, 0);
        if (!committed) { node.x = from.x; node.y = from.y; drawBlock(); updateWires(); sizeCanvas(); return; }
        const point = { module: module.id, x: coord(node.x - NODE_WIDTH / 2), y: coord(node.y) };
        run(async () => {
          try {
            await checked(api.positionModules(doc.path, [point]));
            doc.state = { ...doc.state, positions: { ...doc.state.positions, [module.id]: { x: point.x, y: point.y } } };
          } catch (error) {
            render();
            throw error;
          }
        });
      });
      const title = module.title;
      const active = state.versions.find(version => version.id === module.active_version_id);
      const caption = isRoot ? 'Original .tex file' : module.unlinked ? 'Not linked' : `${order.join('.')} · ${active ? versionLabel(active) : 'Saved'} source`;
      item.setAttribute('aria-label', title);
      item.title = `${title} · ${caption}`;
      item.append(el('strong', title), el('small', caption));
      block.append(item);
      if (!isRoot) connector(block, module);
      if (hasChildren) {
        const collapsed = doc.collapsed.has(module.id);
        const toggle = button(collapsed ? '+' : '−', () => {
          if (collapsed) doc.collapsed.delete(module.id); else doc.collapsed.add(module.id);
          render({ focus: module.id });
        });
        toggle.className = 'graph-branch-toggle';
        toggle.setAttribute('aria-expanded', String(!collapsed));
        toggle.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} ${title}`);
        if (focus === module.id) focusButton = toggle;
        block.append(toggle);
      }
      (module.unlinked ? lane : map).append(block);
    }
    surface.append(map);
    view.append(surface);
    body.append(view, el('p', 'Double-click empty canvas to add a module. Middle-drag to pan or focus the canvas and hold Space while dragging. Only linked modules assemble into the original .tex.', 'graph-note graph-legend'));
    sizeCanvas();
    updateWires();
    if (doc.mapScroll) [view.scrollLeft, view.scrollTop] = doc.mapScroll;
    if ((reveal || !doc.mapScroll) && selectedNode) {
      const left = (selectedNode.x - NODE_WIDTH / 2) * scale, right = left + NODE_WIDTH * scale;
      const top = selectedNode.y * scale;
      if (left < view.scrollLeft || right > view.scrollLeft + view.clientWidth) view.scrollLeft = selectedNode.x * scale - view.clientWidth / 2;
      if (top < view.scrollTop || top + NODE_HEIGHT * scale > view.scrollTop + view.clientHeight) view.scrollTop = top - PAD;
    }
    focusButton?.focus({ preventScroll: true });
  }

  function update(doc, state) {
    doc.state = state;
    if (doc === target) { ++request; render(); }
    onState(doc);
  }

  async function refresh(reload = false) {
    const doc = current();
    if (target !== doc) {
      if (viewport && target) target.mapScroll = [viewport.scrollLeft, viewport.scrollTop];
      viewport = undefined;
      target = doc;
    }
    const token = ++request;
    render({ reveal: !reload });
    if (!doc || (!reload && doc.state !== undefined)) return;
    try {
      const { state } = await checked(api.state(doc.path, hasOriginalDraft(doc)));
      if (token === request) update(doc, state);
    } catch (error) {
      if (token === request) update(doc, error);
    }
  }

  return { refresh, update, setBusy: busy => { body.inert = busy; } };
}
