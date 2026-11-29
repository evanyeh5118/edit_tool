import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { api, errorText, short, versionLabel, type Layout, type Mode, type Project, type Version, type Workspace } from './api';
import { Diagram } from './Diagram';
import { VersionEditor } from './VersionEditor';
import { Preview } from './Preview';
import './style.css';

type Frame = { unitId: string; title: string; selectedId: string; pinnedId?: string; path?: number[] };
const rootFrame = (p: Project): Frame => ({ unitId: p.root_unit_id, title: p.title, selectedId: p.head_root_version_id, pinnedId: p.head_root_version_id, path: [] });

function Projects() {
  const [project, setProject] = useState<Project>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Project[]>('/projects').then(setProjects).catch(e => setError(errorText(e))); }, []);
  const create = async (demo: boolean) => {
    setBusy(true); setError('');
    try {
      const next = await api<Project>('/projects', { body: { title: demo ? 'Paper (demo)' : title, demo } });
      setProjects(prev => [...prev, next]); setProject(next); setTitle('');
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <><header className="app-header"><strong>Manuscript workspace</strong>{project && <button onClick={() => setProject(undefined)}>All projects</button>}</header>
    {project ? <Manuscript key={project.id} initial={project} /> : <main className="projects">
      <h1>Local projects</h1><p className="muted">Branch a sentence, a section, or an entire paper. Adopt only the versions you want to publish into the manuscript.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="row align-end" onSubmit={(e: FormEvent) => { e.preventDefault(); void create(false); }}>
        <label>Project title<input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} /></label>
        <button className="primary" disabled={busy || !title.trim()}>Create project</button>
        <button type="button" disabled={busy} onClick={() => void create(true)}>Create nested demo</button>
      </form>
      <ul>{projects.map(p => <li key={p.id}><button disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { setProject(await api<Project>(`/projects/${p.id}`)); }
        catch (e) { setError(errorText(e)); }
        finally { setBusy(false); }
      }}>{p.title}</button></li>)}</ul>
    </main>}
  </>;
}

function Manuscript({ initial }: { initial: Project }) {
  const [project, setProject] = useState(initial);
  const [frames, setFrames] = useState([rootFrame(initial)]);
  const [revision, refresh] = useState(0);
  const [mode, setMode] = useState<Mode>('composition');
  const [workspace, setWorkspace] = useState<Workspace>();
  const layouts = useRef<Record<string, Layout>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const frame = frames[frames.length - 1];
  const work = workspace?.selected.id === frame.selectedId ? workspace : undefined;
  useEffect(() => {
    const controller = new AbortController();
    api<Workspace>(`/units/${frame.unitId}/workspace?version_id=${frame.selectedId}`, { signal: controller.signal })
      .then(next => { if (!controller.signal.aborted) setWorkspace(next); })
      .catch(e => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => controller.abort();
  }, [frame.unitId, frame.selectedId, revision]);
  const reload = () => refresh(n => n + 1);
  const select = (id: string) => {
    if (id === frame.selectedId) return;
    setError(''); setFrames(prev => [...prev.slice(0, -1), { ...prev[prev.length - 1], selectedId: id }]);
  };
  const open = (index: number) => {
    if (busy || !work) return;
    const id = work.slots[index].child_version_id;
    const child = work.child_versions.find(v => v.id === id)!;
    const unit = work.children.find(u => u.id === child.unit_id)!;
    const path = frame.path && frame.pinnedId === frame.selectedId ? [...frame.path, index] : undefined;
    setError(''); setFrames(prev => [...prev, { unitId: unit.id, title: unit.title, pinnedId: id, selectedId: id, path }]);
  };
  const perform = async (action: () => Promise<void>) => {
    setError(''); setBusy(true);
    try { await action(); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const saved = (v: Version) => { select(v.id); reload(); setMode(v.kind === 'composite' ? 'composition' : 'history'); };
  const adopt = () => void perform(async () => {
    const next = await api<Project>(`/projects/${project.id}/adopt`, { body: { expected_head: project.head_root_version_id,
      base_root: project.head_root_version_id, slot_path: frame.path, replacement: frame.selectedId } });
    // Re-open the same slot path by following the newly pinned manuscript snapshot.
    const nextFrames = [rootFrame(next)];
    setProject(next); setFrames([nextFrames[0]]); reload();
    for (const index of frame.path ?? []) {
      const parent = nextFrames[nextFrames.length - 1];
      const scope = await api<Workspace>(`/units/${parent.unitId}/workspace?version_id=${parent.selectedId}`);
      const id = scope.slots[index].child_version_id;
      const version = scope.child_versions.find(v => v.id === id)!;
      const child = scope.children.find(u => u.id === version.unit_id)!;
      nextFrames.push({ unitId: child.id, title: child.title, selectedId: id, pinnedId: id, path: [...parent.path!, index] });
    }
    setFrames([...nextFrames]);
  });
  return <main className="workspace">
    <div className="writing">
      <h1>{project.title}</h1>
      <div className="row"><span>Manuscript head: <code>{short(project.head_root_version_id)}</code></span>
        <button disabled={busy} onClick={() => void perform(async () => {
          const current = await api<Project>(`/projects/${project.id}`);
          setProject(current); setFrames([rootFrame(current)]); setMode('composition'); reload();
        })}>Return to manuscript head</button></div>
      <nav aria-label="Workspace breadcrumbs" className="row breadcrumbs">{frames.map((f, i) => <button key={i} disabled={busy || i === frames.length - 1}
        onClick={() => { setError(''); setFrames(prev => prev.slice(0, i + 1)); }}>{f.title}</button>)}</nav>
      {error && <p className="error" role="alert">{error}</p>}
      {work ? <>
        <div className="row workspace-toolbar">
          <label>Inspect version<select value={frame.selectedId} disabled={busy} onChange={e => select(e.target.value)}>
            {work.versions.map(v => <option key={v.id} value={v.id}>{versionLabel(v)}</option>)}
          </select></label>
          <span className="muted">{frame.pinnedId === frame.selectedId ? 'Pinned version' : `Candidate · pinned: ${short(frame.pinnedId ?? '')}`}{!frame.path && ' · outside manuscript head'}</span>
          <button disabled={busy || !frame.path || frame.selectedId === frame.pinnedId} onClick={adopt}>Adopt into manuscript</button>
        </div>
        {!frame.path && <p className="muted">This slot is part of an unadopted assembly. Adopt that assembly first to update its nested slots directly.</p>}
        <div className="row toolbar" aria-label="Graph view">
          <button aria-pressed={mode === 'composition'} onClick={() => setMode('composition')}>Composition</button>
          <button aria-pressed={mode === 'history'} onClick={() => setMode('history')}>History</button>
        </div>
        <Diagram key={`${frame.selectedId}:${mode}`} work={work} mode={mode} pinnedId={frame.pinnedId} onError={setError}
          localLayout={layouts.current[`${frame.selectedId}:${mode}`]}
          onLayout={layout => { layouts.current[`${frame.selectedId}:${mode}`] = layout; }}
          onSelect={id => { if (!busy) select(id); }} onOpen={open} />
        {mode === 'composition' && work.slots.length > 0 && <div className="row slot-links">{work.slots.map((slot, i) => {
          const v = work.child_versions.find(v => v.id === slot.child_version_id)!;
          return <button disabled={busy} key={i} onClick={() => open(i)}>Open {work.children.find(u => u.id === v.unit_id)?.title} · V{v.ordinal}</button>;
        })}</div>}
        <VersionEditor key={frame.selectedId} work={work} busy={busy} perform={perform} onSaved={saved} onRefresh={reload} />
      </> : (!error && <p role="status">Loading workspace…</p>)}
    </div>
    <Preview project={project} revision={revision} />
  </main>;
}

createRoot(document.getElementById('root')!).render(<Projects />);
