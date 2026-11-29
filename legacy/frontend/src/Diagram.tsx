import { useEffect, useRef, useState } from 'react';
import { Background, Controls, MarkerType, Position, ReactFlow, useNodesState, type Edge, type Node, type Viewport } from '@xyflow/react';
import ELK from 'elkjs/lib/elk.bundled.js';
import '@xyflow/react/dist/style.css';
import { api, errorText, versionLabel, type Layout, type Mode, type Workspace } from './api';

const elk = new ELK();

type Props = {
  work: Workspace; mode: Mode; pinnedId?: string; onError: (error: string) => void;
  onSelect: (id: string) => void; onOpen: (index: number) => void;
  localLayout?: Layout; onLayout: (layout: Layout) => void;
};

function graph({ work, mode, pinnedId, localLayout }: Props) {
  const selected = work.selected.id;
  const nodes: Node[] = mode === 'composition' ? work.slots.map((slot, index) => {
    const v = work.child_versions.find(v => v.id === slot.child_version_id)!;
    const unit = work.children.find(u => u.id === v.unit_id)!;
    return { id: String(index), position: { x: index * 230, y: 20 }, data: { label: `${index + 1}. ${unit.title} · V${v.ordinal}` } };
  }) : work.versions.map((v, index) => ({
    id: v.id, position: { x: index * 230, y: 20 },
    data: { label: `${versionLabel(v)}${v.id === pinnedId ? ' (pinned)' : ''}` },
    selected: v.id === selected,
    className: v.id === pinnedId ? 'pinned-node' : undefined,
  }));
  const links = mode === 'composition' ? work.slots.slice(1).map((_, i) => [String(i), String(i + 1)])
    : work.edges.map(e => [e.parent_version_id, e.version_id]);
  const edges: Edge[] = links.map(([source, target]) => ({
    id: `${source}-${target}`, source, target, type: 'smoothstep',
    markerEnd: { type: MarkerType.ArrowClosed, color: mode === 'history' ? '#9460bd' : '#327685' },
    style: { stroke: mode === 'history' ? '#9460bd' : '#327685', strokeDasharray: mode === 'history' ? '5 3' : undefined },
  }));
  const layout = localLayout ?? work.layouts[mode];
  return { nodes: nodes.map(n => ({ ...n, sourcePosition: Position.Right, targetPosition: Position.Left,
    draggable: true, position: layout?.positions[n.id] ?? n.position })), edges, layout };
}

export function Diagram(props: Props) {
  const { work, mode, onOpen, onSelect, onError, onLayout } = props;
  const [initial] = useState(() => graph(props));
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const touched = useRef(false);
  const viewport = useRef(initial.layout?.viewport);
  const instance = useRef<{ fitView: (options?: { padding: number }) => unknown } | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSave = useRef<(() => void) | undefined>(undefined);
  const saving = useRef(Promise.resolve());
  const persist = (current: Node[], view = viewport.current) => {
    const body = { positions: Object.fromEntries(current.map(n => [n.id, n.position])), viewport: view };
    onLayout(body);
    pendingSave.current = () => {
      saving.current = saving.current.then(() => api(`/workspaces/${work.selected.id}/layout/${mode}`, { method: 'PUT', body }))
        .then(() => undefined).catch(e => onError(errorText(e)));
    };
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { pendingSave.current?.(); pendingSave.current = undefined; }, 250);
  };
  useEffect(() => () => { clearTimeout(saveTimer.current); pendingSave.current?.(); pendingSave.current = undefined; }, []);
  useEffect(() => {
    if (initial.layout || !initial.nodes.length) return;
    let cancelled = false;
    elk.layout({ id: 'root', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.spacing.nodeNode': '28', 'elk.layered.spacing.nodeNodeBetweenLayers': '52' },
      children: initial.nodes.map(n => ({ id: n.id, width: 180, height: 58 })),
      edges: initial.edges.map(e => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    }).then(result => {
      if (cancelled || touched.current) return;
      const positions = new Map(result.children?.map(node => [node.id, { x: node.x ?? 0, y: node.y ?? 0 }]));
      setNodes(nodes => nodes.map(node => ({ ...node, position: positions.get(node.id) ?? node.position })));
      requestAnimationFrame(() => { if (!cancelled && !touched.current) void instance.current?.fitView({ padding: 0.25 }); });
    }).catch(() => { /* Keep the initial horizontal layout. */ });
    return () => { cancelled = true; };
  }, [initial, setNodes]);
  if (!initial.nodes.length) return <div className="empty-diagram">This version has no composition slots. Open History to see its versions.</div>;
  return <div className="diagram"><ReactFlow nodes={nodes} edges={initial.edges} onNodesChange={onNodesChange}
    fitView={!initial.layout?.viewport} defaultViewport={initial.layout?.viewport} minZoom={0.1} maxZoom={4}
    nodesConnectable={false} deleteKeyCode={null} onInit={flow => { instance.current = flow; }}
    onNodeClick={(_, node) => mode === 'composition' ? onOpen(Number(node.id)) : onSelect(node.id)}
    onNodeDragStart={() => { touched.current = true; }}
    onNodeDragStop={(_, node) => { persist(nodes.map(n => n.id === node.id ? node : n)); }}
    onMoveEnd={(event, view: Viewport) => { viewport.current = view; if (event) { touched.current = true; persist(nodes, view); } }}>
    <Background /><Controls showInteractive={false} />
  </ReactFlow></div>;
}
