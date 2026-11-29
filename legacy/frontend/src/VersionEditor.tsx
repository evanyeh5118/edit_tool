import { useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { api, errorText, versionLabel, type Slot, type Version, type Workspace } from './api';

const latexMode = StreamLanguage.define(stex);
type Part = { title: string; start: number; end: number };

// CodeMirror stores one character per newline; Python indexes Unicode code points.
function sourceOffset(source: string, normalizedOffset: number) {
  const normalized = source.replace(/\r\n?|\n/g, '\n');
  const prefix = normalized.slice(0, normalizedOffset);
  // CRLF consumes two source code points, while bare CR and LF consume one.
  const newlineCount = prefix.split('\n').length - 1;
  const endings = source.match(/\r\n|\r|\n/g) ?? [];
  return Array.from(prefix).length + endings.slice(0, newlineCount).filter(s => s === '\r\n').length;
}

export function VersionEditor({ work, busy, perform, onSaved, onRefresh }: {
  work: Workspace; busy: boolean; perform: (action: () => Promise<void>) => void;
  onSaved: (v: Version) => void; onRefresh: () => void;
}) {
  const base = work.selected;
  const [title, setTitle] = useState(base.title);
  const [source, setSource] = useState(base.latex_source ?? '');
  const [prefix, setPrefix] = useState(base.wrapper_prefix);
  const [suffix, setSuffix] = useState(base.wrapper_suffix);
  const [slots, setSlots] = useState<Slot[]>(work.slots);
  const [parents, setParents] = useState<string[]>([]);
  const [addSlot, setAddSlot] = useState('');
  const [childTitle, setChildTitle] = useState('');
  const [childType, setChildType] = useState('fragment');
  const [childSource, setChildSource] = useState('');
  const [partTitle, setPartTitle] = useState('');
  const [parts, setParts] = useState<Part[]>([]);
  const [selection, setSelection] = useState({ from: 0, to: 0 });
  const [splitError, setSplitError] = useState('');
  const option = (v: Workspace['child_versions'][number]) => `${work.children.find(unit => unit.id === v.unit_id)?.title} / ${versionLabel(v)}`;
  const editSlot = (i: number, update: Partial<Slot>) => setSlots(prev => prev.map((slot, index) => index === i ? { ...slot, ...update } : slot));
  const move = (i: number, step: number) => setSlots(prev => {
    const next = [...prev];
    [next[i], next[i + step]] = [next[i + step], next[i]];
    return next;
  });
  const addRange = () => {
    try {
      const start = sourceOffset(source, selection.from), end = sourceOffset(source, selection.to);
      if (start === end || !partTitle.trim()) throw new Error('Select text in the editor and give the range a name.');
      if (parts.some(part => start < part.end && end > part.start)) throw new Error('Ranges must not overlap.');
      setParts([...parts, { title: partTitle.trim(), start, end }].sort((a, b) => a.start - b.start));
      setPartTitle(''); setSplitError('');
    } catch (e) { setSplitError(errorText(e)); }
  };
  return <section className="editor">
    <h2>{versionLabel(base)}</h2>
    <p className="muted">Edit a draft below. Saving creates a candidate without changing the manuscript.</p>
    <label>Version title <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} /></label>
    {base.kind === 'text' ? <CodeMirror aria-label="LaTeX source" value={source} height="220px" extensions={[latexMode]}
      onChange={next => { setSource(next); setParts([]); }} onUpdate={update => {
        if (update.selectionSet || update.docChanged) {
          const { from, to } = update.state.selection.main;
          setSelection({ from, to });
        }
      }} /> : <>
      <label>LaTeX before children<textarea rows={3} value={prefix} onChange={e => setPrefix(e.target.value)} /></label>
      {slots.map((slot, i) => <div className="slot" key={i}>
        <SelectVersion label={`Slot ${i + 1}`} value={slot.child_version_id} onChange={id => editSlot(i, { child_version_id: id })} work={work} option={option} />
        <label>LaTeX after this slot<textarea rows={1} value={slot.separator_after} onChange={e => editSlot(i, { separator_after: e.target.value })} /></label>
        <div className="row"><button disabled={i === 0} onClick={() => move(i, -1)}>Move up</button>
          <button disabled={i === slots.length - 1} onClick={() => move(i, 1)}>Move down</button>
          <button onClick={() => setSlots(prev => prev.filter((_, index) => i !== index))}>Remove</button></div>
      </div>)}
      <div className="row align-end">
        <SelectVersion label="Child version" value={addSlot} onChange={setAddSlot} work={work} option={option} empty />
        <button disabled={!addSlot} onClick={() => { setSlots(prev => [...prev, { child_version_id: addSlot, separator_after: '\n' }]); setAddSlot(''); }}>Add slot</button>
      </div>
      <label>LaTeX after children<textarea rows={3} value={suffix} onChange={e => setSuffix(e.target.value)} /></label>
      <details><summary>Create a new child unit</summary>
        <label>Child title<input maxLength={200} value={childTitle} onChange={e => setChildTitle(e.target.value)} /></label>
        <label>Unit type<input value={childType} onChange={e => setChildType(e.target.value)} /></label>
        <label>Initial LaTeX<textarea rows={3} value={childSource} onChange={e => setChildSource(e.target.value)} /></label>
        <button disabled={busy || !childTitle.trim() || !childType.trim()} onClick={() => perform(async () => {
          const v = await api<Version>(`/units/${work.unit.id}/children`, { body: { title: childTitle, unit_type: childType, source: childSource } });
          setSlots(prev => [...prev, { child_version_id: v.id, separator_after: '\n' }]);
          setChildTitle(''); setChildSource(''); onRefresh();
        })}>Create child and add slot to draft</button>
      </details>
    </>}
    {work.versions.length > 1 && <details><summary>Merge with other versions</summary>
      <p className="muted">Edit the result manually and select additional versions to record as merge parents.</p>
      {work.versions.filter(v => v.id !== base.id).map(v => <label className="check" key={v.id}>
        <input type="checkbox" checked={parents.includes(v.id)} onChange={e => setParents(prev => e.target.checked ? [...prev, v.id] : prev.filter(id => id !== v.id))} /> {versionLabel(v)}</label>)}
    </details>}
    <button className="primary" disabled={busy || !title.trim()} onClick={() => perform(async () => {
      const v = await api<Version>(`/units/${work.unit.id}/versions`, { body: {
        title, kind: base.kind, parents: [base.id, ...parents],
        ...(base.kind === 'text' ? { source } : { slots, prefix, suffix }),
      } });
      onSaved(v);
    })}>{parents.length ? 'Save merge candidate' : 'Save version candidate'}</button>
    {base.kind === 'text' && <details><summary>Decompose into nested units</summary>
      <p className="muted">Select and name one or more ranges of the saved source. Unselected text stays in the surrounding LaTeX. Save and select a candidate first if you changed the text.</p>
      <div className="row align-end"><label>Range name<input maxLength={200} value={partTitle} onChange={e => setPartTitle(e.target.value)} /></label>
        <button disabled={source !== base.latex_source || selection.from === selection.to} onClick={addRange}>Add selected range</button></div>
      {splitError && <p role="alert">{splitError}</p>}
      <ul>{parts.map((part, i) => <li key={part.start}>{part.title} ({part.start}–{part.end}) <button onClick={() => setParts(prev => prev.filter((_, index) => index !== i))}>Remove</button></li>)}</ul>
      <button disabled={busy || !parts.length || source !== base.latex_source} onClick={() => perform(async () => {
        onSaved(await api<Version>(`/versions/${base.id}/decompose`, { body: { parts } }));
      })}>Save decomposed candidate</button>
    </details>}
  </section>;
}

function SelectVersion({ label, value, onChange, work, option, empty }: {
  label: string; value: string; onChange: (id: string) => void; work: Workspace;
  option: (v: Workspace['child_versions'][number]) => string; empty?: boolean;
}) {
  return <label>{label}<select value={value} onChange={e => onChange(e.target.value)}>
    {empty && <option value="">Choose a child version</option>}
    {work.child_versions.map(v => <option value={v.id} key={v.id}>{option(v)}</option>)}
  </select></label>;
}
