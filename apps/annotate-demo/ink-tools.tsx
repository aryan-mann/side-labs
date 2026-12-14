import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { createInkLayer, type InkOptions } from '@side-labs/annotate/ink';
import type { InkNote, RecordItem } from './storage';
import { Icon } from './icons';
import './ink.css';

type Change = { add: InkNote[]; remove: InkNote[] };
type History = { undo: Change[]; redo: Change[] };
type Props = {
  source: File | string;
  layer: ReturnType<typeof createInkLayer>;
  mode: 'auto' | 'write' | 'read';
  group: string;
  page: number;
  zoom: number;
  setZoom: (value: number) => void;
  notes: RecordItem[];
  setNotes: Dispatch<SetStateAction<RecordItem[]>>;
};

const pens = ['#2552c3', '#20232b', '#cf3946', '#09785f'];
const markers = ['#ffcd19', '#61c9ff', '#ff83aa', '#5fdc92'];

export function InkTools({ source, layer, mode, group, page, zoom, setZoom, notes, setNotes }: Props) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [tool, setTool] = useState<InkOptions['tool']>('pen');
  const [selected, setSelected] = useState<string[]>([]);
  const [pen, setPen] = useState(pens[0]);
  const [marker, setMarker] = useState(markers[0]);
  const [width, setWidth] = useState(2.5);
  const [partial, setPartial] = useState(true);
  const [radius, setRadius] = useState(10);
  const [layerId, select] = useState('Practice');
  const [extra, setExtra] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [history, setHistory] = useState<Record<string, History>>({});
  const readout = useRef<HTMLOutputElement>(null);
  const strokes = notes.filter((n): n is InkNote => n.set === group && n.anchor.kind === 'ink');
  const names = [...new Set(['Practice', 'Corrections', ...extra, ...strokes.map(s => s.layerId)])];
  const key = (name: string, n: number) => JSON.stringify([name,n]);
  const scope = key(layerId,page);
  const isHidden = (name: string, n: number) => hidden.includes(key(name,0)) || hidden.includes(key(name,n));
  const current = strokes.filter(s => s.anchor.page === page && s.layerId === layerId);
  const visible = strokes.filter(s => !isHidden(s.layerId,s.anchor.page));
  const selection = new Set(selected);
  const chosen = visible.filter(s => s.layerId === layerId && selection.has(s.id));
  const journal = history[scope] ?? { undo: [], redo: [] };
  const color = tool === 'marker' ? marker : pen;

  function apply({add,remove}: Change) {
    const ids = new Set(remove.map(s => s.id));
    const replacements = new Map(add.map(s => [s.id,s]));
    setNotes(all => [...all.filter(s => !ids.has(s.id) || replacements.has(s.id))
      .map(s => replacements.get(s.id) ?? s), ...add.filter(s => !ids.has(s.id))]);
  }
  function commit(change: Change, at = scope) {
    apply(change);
    setHistory(all => ({ ...all, [at]: { undo: [...(all[at]?.undo ?? []).slice(-99), change], redo: [] } }));
  }
  function move(from: 'undo' | 'redo') {
    const to = from === 'undo' ? 'redo' : 'undo';
    const change = journal[from].at(-1);
    if (!change) return;
    apply(from === 'undo' ? {add: change.remove, remove: change.add} : change);
    setHistory({ ...history, [scope]: { ...journal, [from]: journal[from].slice(0,-1), [to]: [...journal[to], change] } });
  }
  function toggle(name: string, n: number) {
    if (name === layerId) setSelected([]);
    const id = key(name,n);
    setHidden(h => h.includes(id) ? h.filter(k => k !== id) : [...h,id]);
  }
  function activate(name: string) {
    setSelected([]);
    select(name);
    setHidden(h => h.filter(id => id !== key(name,0) && id !== key(name,page)));
    document.getElementById('ink-layers')?.hidePopover();
  }

  useLayoutEffect(() => { setSelected([]); }, [tool,mode,page]);

  useLayoutEffect(() => {
    layer.update({
      strokes: visible,
      canWrite: n => !isHidden(layerId,n),
      layerId, color, size: tool === 'marker' ? width * 5 : width,
      input: mode === 'write' ? 'pen-and-mouse' : 'auto',
      tool: mode === 'read' ? 'off' : tool, zoom, onZoom: setZoom,
      selectedIds: selected, onSelectionChange: setSelected,
      onTransform(changes) {
        const anchors = new Map(changes.map(c => [c.id,c.anchor]));
        const remove = chosen.filter(s => anchors.has(s.id));
        const add = remove.map(s => ({ ...s, anchor: anchors.get(s.id)! }));
        if (remove.length) commit({add,remove},key(layerId,remove[0].anchor.page));
      },
      onStroke(anchor, name) {
        if (isHidden(name,anchor.page)) return;
        const mark: InkNote = { id: crypto.randomUUID(), set: group, layerId: name, anchor, comment: '',
          metadata: { createdAt: Date.now() } };
        commit({add: [mark], remove: []}, key(name, anchor.page));
      },
      onErase(ids) {
        const remove = strokes.filter(s => ids.includes(s.id));
        if (remove.length) commit({add: [], remove}, key(remove[0].layerId, remove[0].anchor.page));
      },
      eraserRadius: radius,
      onPartialErase: partial ? changes => {
        const cuts = new Map(changes.map(c => [c.id, c.fragments]));
        const remove = strokes.filter(s => cuts.has(s.id));
        const add = remove.flatMap(s => cuts.get(s.id)!.map(anchor => ({ ...s, id: crypto.randomUUID(), anchor })));
        if (remove.length) commit({add, remove}, key(remove[0].layerId, remove[0].anchor.page));
      } : undefined,
      onSample({type,pressure}) {
        if (readout.current) readout.current.value = type + ' · ' + Math.round(pressure*100) + '%';
      },
    });
  });

  if (mode !== 'write') return null;
  return <div className="ink-tools" role="group" aria-label="Handwriting">
    {(['pen','marker','eraser','select'] as const).map((brush,i) => {
      const label = ['Pen', 'Highlighter', partial ? 'Partial eraser' : 'Stroke eraser', 'Select ink'][i];
      return <button key={brush} title={label} aria-label={label} aria-pressed={tool === brush}
        onClick={() => setTool(brush)}><Icon name={brush === 'marker' ? 'highlight' : brush} /></button>;
    })}
    {tool === 'select' ?
      <button title="Delete selected ink" aria-label="Delete selected ink" disabled={!chosen.length}
        onClick={() => {
          commit({add:[],remove:chosen},key(layerId,chosen[0].anchor.page));
          setSelected([]);
        }}><Icon name="trash"/></button> : tool === 'eraser' ?
      <button title="Eraser settings" aria-label="Eraser settings" popoverTarget="ink-eraser">
        <i style={{border:'1.5px solid currentColor', background: partial ? 'transparent' : 'currentColor'}}/><Icon name="down"/>
      </button> :
      <button className="ink-style" title="Color and width" aria-label="Color and width" popoverTarget="ink-style">
        <i style={{background: color}}/><Icon name="down"/>
      </button>}
    <span className="divider" />
    <button aria-label="Undo stroke" title="Undo on this page and layer" disabled={!journal.undo.length}
      onClick={() => move('undo')}><Icon name="undo"/></button>
    <button aria-label="Redo stroke" title="Redo on this page and layer" disabled={!journal.redo.length}
      onClick={() => move('redo')}><Icon name="redo"/></button>
    <span className="divider" />
    <button className="layer-trigger" title="Ink layers" aria-label="Ink layers" popoverTarget="ink-layers">
      <Icon name={isHidden(layerId,page) ? 'hidden' : 'layers'}/><span>{layerId}</span><Icon name="down"/>
    </button>
    {tool === 'select' ? <output>{chosen.length ? chosen.length + ' selected' : 'Circle ink'}</output> :
      <output title="Input and pressure" ref={readout}>Pressure</output>}
    {isHidden(layerId,page) && <button className="unhide" onClick={() => activate(layerId)}>Show hidden ink</button>}
    <div id="ink-eraser" className="ink-popup" popover="auto">
      <button aria-pressed={partial} onClick={() => setPartial(true)}>Erase part of a stroke</button>
      <button aria-pressed={!partial} onClick={() => setPartial(false)}>Erase whole strokes</button>
      <label>Size <input type="range" min="3" max="24" value={radius}
        onChange={e => setRadius(Number(e.target.value))}/>{radius * 2}</label>
    </div>
    <div id="ink-style" className="ink-popup" popover="auto">
      <div className="swatches">
        {(tool === 'marker' ? markers : pens).map(c =>
          <button key={c} aria-label={'Use ' + c} aria-pressed={c === color}
            onClick={() => tool === 'marker' ? setMarker(c) : setPen(c)}><i style={{background:c}}/></button>)}
      </div>
      <label>Width <input type="range" min="1" max="6" step=".5" value={width}
        onChange={e => setWidth(Number(e.target.value))}/>{width}</label>
    </div>
    <div id="ink-layers" className="ink-popup" popover="auto">
      <h2>Ink layers</h2>
      {names.map(name => <div className="ink-row" key={name}>
        <button aria-pressed={layerId === name} onClick={() => activate(name)}>{name}</button>
        <button title="Toggle on all pages" aria-label={'Toggle ' + name + ' on all pages'} onClick={() => toggle(name,0)}>
          <Icon name={hidden.includes(key(name,0)) ? 'hidden' : 'eye'} />
        </button>
      </div>)}
      <button className="new-layer" onClick={() => {
        const name = prompt('Name this layer')?.trim().slice(0,60);
        if (!name) return;
        setExtra(all => [...all,name]);
        activate(name);
      }}>+ New layer</button>
      <hr/>
      <small>{layerId} · Page {page} · {current.length} strokes</small>
      <button onClick={() => isHidden(layerId,page) ? activate(layerId) : toggle(layerId,page)}>
        {isHidden(layerId,page) ? 'Show' : 'Hide'} on this page
      </button>
      <button disabled={!current.length} onClick={() => commit({ add: [], remove: current })}>Clear this page</button>
      <hr/>
      <button disabled={!visible.length || exporting} onClick={async () => {
        setExporting(true);
        setExportError(false);
        try {
          const { downloadInk } = await import('./export-ink');
          await downloadInk(source, visible);
        } catch { setExportError(true); }
        finally { setExporting(false); }
      }}>{exporting ? 'Preparing PDF…' : 'Download PDF with visible ink'}</button>
      {exportError && <small role="alert">Could not export this PDF.</small>}
    </div>
  </div>;
}
