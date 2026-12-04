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

export function review(title, content, acceptLabel) {
  const dialog = el('dialog', undefined, 'graph-dialog');
  const heading = el('h2', title);
  heading.id = 'graph-dialog-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const actions = el('div', undefined, 'dialog-actions');
  const cancel = button('Cancel', () => dialog.close());
  cancel.autofocus = true;
  const accept = button(acceptLabel, () => dialog.close('apply'));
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

export function decompositionReview({ prefix, suffix, parts }) {
  const body = el('div');
  body.append(el('p', 'These modules are exact slices of the selected version. Saving the child graph does not change assembly.'));
  const detail = (title, text) => {
    const item = el('details');
    item.append(el('summary', title), el('pre', text));
    return item;
  };
  if (prefix) body.append(detail('Preserved LaTeX before the modules', prefix));
  for (const [index, part] of parts.entries()) body.append(detail(`${index + 1}. ${part.title}`, part.latex));
  if (suffix) body.append(detail('Preserved LaTeX after the modules', suffix));
  return review('Review decomposition', body, 'Save child graph');
}

export function reviewChanges(before, after) {
  const split = text => text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g).filter(Boolean);
  const oldLines = split(before), newLines = split(after);
  let first = 0, oldEnd = oldLines.length, newEnd = newLines.length;
  while (first < oldEnd && first < newEnd && oldLines[first] === newLines[first]) first++;
  while (oldEnd > first && newEnd > first && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const diff = el('div');
  diff.append(el('p', `Changed range from line ${first + 1}. The new version will be saved inactive.`),
    el('h3', 'Before'), el('pre', oldLines.slice(first, oldEnd).join('') || '(no lines)', 'graph-diff-before'),
    el('h3', 'After'), el('pre', newLines.slice(first, newEnd).join('') || '(no lines)', 'graph-diff-after'));
  return review('Review changes', diff, 'Save inactive version');
}

const NODE_WIDTH = 126, NODE_HEIGHT = 62, COLUMN = 148, LEVEL = 108, PAD = 18;
const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);

function layout(state, collapsed) {
  const root = state.modules.find(module => !module.parent_id);
  const children = new Map();
  for (const module of state.modules) {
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
  visit(root, 0, [], null);
  return { nodes, links, width: PAD * 2 + NODE_WIDTH + (leaves - 1) * COLUMN, height: PAD * 2 + maxDepth * LEVEL + NODE_HEIGHT };
}

export function createGraphPanel({ api, checked, current, selection, importSource, openNode, transact, status, onState }) {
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
    if (!state) {
      body.append(el('p', 'Import a saved snapshot to start. Graph edits do not change the .tex file.'));
      const source = importSource();
      if (source) {
        body.append(button('Import saved source', () => run(async () => {
          const { state: imported } = await checked(api.import(target.path, source.revision));
          update(target, imported);
          status('Imported saved LaTeX into the manuscript graph.');
        }), source.dirty));
        if (source.dirty) body.append(el('p', 'Save the file before importing.'));
      }
      return;
    }
    if (state.stale) body.append(el('p', 'The saved .tex file differs from the imported snapshot. The graph still uses its own versions.', 'graph-note'));
    const doc = target;
    const selected = selection() ?? state.modules.find(module => !module.parent_id).id;
    if (reveal) {
      const byId = new Map(state.modules.map(module => [module.id, module]));
      for (let parent = byId.get(selected)?.parent_id; parent; parent = byId.get(parent)?.parent_id) doc.collapsed.delete(parent);
    }
    const actions = el('div', undefined, 'graph-actions graph-map-toolbar');
    actions.append(button('Refresh graph', () => refresh(true)));
    if (doc.collapsed.size) actions.append(button('Expand all', () => { doc.collapsed.clear(); render({ reveal: true }); }));
    body.append(actions);
    const { nodes, links, width, height } = layout(state, doc.collapsed);
    viewport = el('div', undefined, 'graph-viewport');
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'group');
    viewport.setAttribute('aria-label', 'Module blocks');
    const map = el('div', undefined, 'graph-map');
    map.style.width = `${width}px`;
    map.style.height = `${height}px`;
    const wires = svg('svg');
    wires.setAttribute('width', width);
    wires.setAttribute('height', height);
    wires.setAttribute('aria-hidden', 'true');
    wires.classList.add('graph-wires');
    for (const [parent, child] of links) {
      const path = svg('path');
      const start = parent.y + NODE_HEIGHT, end = child.y, middle = (start + end) / 2;
      path.setAttribute('d', `M${parent.x} ${start} V${middle} H${child.x} V${end}`);
      if (child.module.id === selected) path.classList.add('graph-wire-selected');
      wires.append(path);
    }
    map.append(wires);
    let selectedNode, focusButton;
    for (const { module, x, y, order, hasChildren } of nodes) {
      const block = el('div', undefined, 'graph-block');
      block.style.left = `${x - NODE_WIDTH / 2}px`;
      block.style.top = `${y}px`;
      const item = button('', () => run(() => openNode(doc, module)));
      item.className = 'graph-node';
      item.dataset.module = module.id;
      item.setAttribute('aria-pressed', String(module.id === selected));
      if (module.id === selected) selectedNode = { x, y };
      const title = module.parent_id ? module.title : 'Manuscript';
      const active = state.versions.find(version => version.id === module.active_version_id)?.ordinal;
      const caption = !module.parent_id ? 'Assembled LaTeX' : `${order.join('.')} · ${module.use_children ? 'Uses children' : `V${active} source`}`;
      item.setAttribute('aria-label', title);
      item.title = `${title} · ${caption}`;
      item.append(el('strong', title), el('small', caption));
      block.append(item);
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
      map.append(block);
    }
    viewport.append(map);
    body.append(viewport, el('p', 'Branches show containment. Numbers show assembly order.', 'graph-note graph-legend'));
    if (doc.mapScroll) [viewport.scrollLeft, viewport.scrollTop] = doc.mapScroll;
    if ((reveal || !doc.mapScroll) && selectedNode) {
      const left = selectedNode.x - NODE_WIDTH / 2, right = left + NODE_WIDTH;
      if (left < viewport.scrollLeft || right > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = selectedNode.x - viewport.clientWidth / 2;
      if (selectedNode.y < viewport.scrollTop || selectedNode.y + NODE_HEIGHT > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = selectedNode.y - PAD;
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
      const { state } = await checked(api.state(doc.path));
      if (token === request) update(doc, state);
    } catch (error) {
      if (token === request) update(doc, error);
    }
  }

  return { refresh, update, setBusy: busy => { body.inert = busy; }, dirtyChanged: () => { if (target?.state === null) render(); } };
}
