import { useEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, errorText, short, versionLabel, type Build, type Pdf, type Project, type Workspace } from './api';

GlobalWorkerOptions.workerSrc = worker;

export function Preview({ project, revision }: { project: Project; revision: number }) {
  const head = project.head_root_version_id;
  const [roots, setRoots] = useState<Workspace['versions']>([]);
  const [historical, setHistorical] = useState('');
  const target = historical || head;
  const [attempted, setAttempted] = useState('');
  const [lastGood, setLastGood] = useState<Pdf | null>(null);
  const [build, setBuild] = useState<Build>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<Pdf | null>(`/projects/${project.id}/builds/latest-success`, { signal: controller.signal })
      .then(last => { if (!controller.signal.aborted) setLastGood(current => current ?? last); })
      .catch(e => { if (!controller.signal.aborted) setError(errorText(e)); });
    return () => { controller.abort(); request.current?.abort(); };
  }, [project.id]);
  useEffect(() => {
    const controller = new AbortController();
    api<Workspace>(`/units/${project.root_unit_id}/workspace?version_id=${head}`, { signal: controller.signal })
      .then(work => { if (!controller.signal.aborted) setRoots(work.versions); }).catch(() => {});
    return () => controller.abort();
  }, [project.root_unit_id, head, revision]);
  useEffect(() => {
    setBusy(false); setError(''); setBuild(undefined); setAttempted('');
    return () => request.current?.abort();
  }, [target]);
  const compile = async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true); setError(''); setBuild(undefined); setAttempted(target);
    try {
      const { id } = await api<{ id: string }>(`/projects/${project.id}/builds`, { body: { root_version_id: target }, signal });
      for (let i = 0; i < 150; i++) {
        const next = await api<Build>(`/builds/${id}`, { signal });
        if (signal.aborted) return;
        setBuild(next);
        if (next.status === 'succeeded') { setLastGood(next); return; }
        if (next.status === 'failed') return;
        await new Promise(resolve => setTimeout(resolve, 800));
        if (signal.aborted) return;
      }
      throw new Error('Timed out waiting for a build result. You can try again.');
    } catch (e) { if (!signal.aborted) setError(errorText(e)); }
    finally { if (!signal.aborted) setBusy(false); }
  };
  const stale = !!lastGood && (lastGood.root_version_id !== target || (attempted === target && (build?.status === 'failed' || !!error)));
  return <aside className="preview">
    <h2>Whole-paper PDF</h2>
    <label>Preview target<select value={historical} onChange={e => setHistorical(e.target.value)}>
      <option value="">Follow manuscript head · {short(head)}</option>
      {roots.map(v => <option value={v.id} key={v.id}>{versionLabel(v)}</option>)}
    </select></label>
    <div className="row"><button className="primary" onClick={() => void compile()}>{busy ? 'Start new build' : 'Compile PDF'}</button>
      <a href={`/api/projects/${project.id}/source/${target}`} target="_blank" rel="noreferrer">View assembled source</a>
    </div>
    {attempted && <p role="status">Build for {short(attempted)}: {build?.status ?? (busy ? 'starting' : 'no result')}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {build?.status === 'failed' && <details open><summary>Compiler output</summary>
      {build.diagnostics.map((d, i) => <div key={i}><strong>main.tex:{d.line}</strong> — {d.message}
        <ul>{d.locations.map((l, j) => <li key={j}>Version {short(l.version_id)}, {l.field}:{l.local_line} · {l.slot_path.length ? `slots ${l.slot_path.map(n => n + 1).join(' / ')}` : 'root'}</li>)}</ul>
      </div>)}<pre>{build.log}</pre></details>}
    {lastGood ? <><p>{stale ? 'Stale preview — last successful PDF' : 'Showing PDF'} for {short(lastGood.root_version_id)} · <a href={`/api/builds/${lastGood.id}/pdf`} target="_blank" rel="noreferrer">Open</a></p>
      <PdfView key={lastGood.id} id={lastGood.id} /></> : <p className="muted">No PDF yet. Compile the manuscript to preview it here.</p>}
  </aside>;
}

function PdfView({ id }: { id: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const task = getDocument({ url: `/api/builds/${id}/pdf`, enableXfa: false });
    let active = true;
    task.promise.then(value => { if (active) setDoc(value); }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; void task.destroy().catch(() => {}); };
  }, [id]);
  useEffect(() => {
    if (!doc) return;
    let active = true;
    let render: ReturnType<Awaited<ReturnType<typeof doc.getPage>>['render']> | undefined;
    doc.getPage(page).then(pdfPage => {
      if (!active || !canvas.current) return;
      const viewport = pdfPage.getViewport({ scale: 1.4 });
      canvas.current.width = viewport.width; canvas.current.height = viewport.height;
      render = pdfPage.render({ canvas: canvas.current, viewport });
      return render.promise;
    }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; render?.cancel(); };
  }, [doc, page]);
  return <>
    {error && <p className="error" role="alert">{error}</p>}
    {doc && <div className="row"><button disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
      <span>Page {page} / {doc.numPages}</span><button disabled={page >= doc.numPages} onClick={() => setPage(p => p + 1)}>Next</button></div>}
    <canvas ref={canvas} aria-label={`PDF page ${page}`} hidden={!doc} />
  </>;
}
