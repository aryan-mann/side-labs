import { useState } from 'react';
import { resolveOptions } from '../document.js';
import type { Board, DocumentModel, Primitive, Values } from '../types.js';
import { Icon, Tool } from './controls.js';
import { clamp } from './geometry.js';
import type { Definitions } from './Preview.js';

type NumericProps = {
  label: string; value: number; onValue(value: number): void;
  min?: number; max?: number; step?: number; unit?: string;
};

// Keep incomplete numbers (including a lone minus sign) local until committed.
function Numeric({ label, value, onValue, min = -Infinity, max = Infinity, step, unit }: NumericProps) {
  const [draft, setDraft] = useState<string>();
  return <span className="sld-field">
    <input aria-label={label} type="number" inputMode={min >= 0 && step === 1 ? "numeric" : "decimal"} enterKeyHint="done" step={step ?? 'any'} min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined} value={draft ?? value} onChange={e => setDraft(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); }
      }} onBlur={() => {
        if (draft && Number.isFinite(+draft)) {
          const next = clamp(step === 1 ? Math.round(+draft) : +draft, min, max);
          if (next !== value) onValue(next);
        }
        setDraft(undefined);
      }} />{unit}</span>;
}

// Permit partial hex strings and empty titles without ever serializing them.
function DraftText({ label, value, color, change }: {
  label: string; value: string; color?: boolean; change(value: string): void;
}) {
  const [draft, setDraft] = useState<string>();
  const valid = (next: string) => color ? /^#[0-9a-f]{6}$/i.test(next) : !!next.trim();
  return <input type="text" aria-label={label} value={draft ?? value} maxLength={color ? 7 : 200}
    onChange={e => {
      const next = e.target.value;
      if (valid(next)) { setDraft(undefined); change(next); }
      else setDraft(next);
    }} onBlur={() => setDraft(undefined)} onKeyDown={e => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') { e.stopPropagation(); setDraft(undefined); }
    }} />;
}

function OptionGroup({ title, definitions, values, change }: {
  title: string; definitions: Definitions; values: Values; change(next: Values): void;
}) {
  const entries = Object.entries(definitions);
  if (!entries.length) return null;
  const resolved = resolveOptions(definitions, values);
  return <section aria-label={title}>
    <div className="sld-heading"><strong title={title}>{title}</strong>
      <Tool icon="reset" title={`Reset ${title}`} disabled={!Object.keys(values).length} onClick={() => change({})} />
    </div>
    {entries.map(([key, def]) => {
      const label = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, c => c.toUpperCase());
      const value = resolved[key];
      function update(next: Primitive) {
        const result = { ...values, [key]: next };
        if (def.value === next) delete result[key];
        change(result);
      }
      const numeric = { label, value: Number(value), min: def.min, max: def.max, step: def.step, onValue: update };
      return <div key={key} className="sld-row">
        <span title={key}>{label}</span>
        {def.type === 'boolean' ? <input aria-label={label} type="checkbox" role="switch" checked={!!value} onChange={e => update(e.target.checked)} />
          : def.type === 'select' ? <select aria-label={label} className="sld-field" value={String(value)} onChange={e => update(e.target.value)}>
            {def.options?.map(item => <option key={item}>{item}</option>)}</select>
          : def.type === 'number' ? <Numeric {...numeric} />
          : def.type === 'range' ? <div className="sld-range">
            <input type="range" aria-label={`${label} slider`} min={def.min} max={def.max} step={def.step} value={Number(value)} onChange={e => update(e.target.valueAsNumber)} />
            <Numeric {...numeric} /></div>
          : <span className="sld-field">
            {def.type === 'color' ? <>
              <input type="color" aria-label={`${label} picker`} value={String(value)} onChange={e => update(e.target.value)} />
              <DraftText color label={label} value={String(value)} change={update} />
            </> : <input type="text" aria-label={label} value={String(value)} onChange={e => update(e.target.value)} />}
          </span>}
      </div>;
    })}
  </section>;
}

export type Tab = 'Properties' | 'Options';
type Props = {
  model: DocumentModel; boards: Board[]; selected?: Board;
  local: Definitions; tab: Tab; setTab(tab: Tab): void; close(): void;
  select(board: Board): void; patch(patch: Partial<Board>): void; setShared(values: Values): void;
};
export function Inspector({ model, boards, selected, local, tab, setTab, close, select, patch, setShared }: Props) {
  const tabs: Tab[] = model.explicit ? ['Properties', 'Options'] : ['Options'];
  const current = tabs.includes(tab) ? tab : tabs[0];
  return <aside aria-label="Inspector" className="sld-panel sld-float">
    <div className="sld-tabs">
      {tabs.map(name => <button key={name} type="button" aria-pressed={current === name} onClick={() => setTab(name)}>{name}</button>)}
      <Tool title="Close inspector" icon="close" onClick={close} />
    </div>
    <div className="sld-scroll" key={current}>
      {current === 'Properties' && <>
        <div className="sld-layers" role="group" aria-label="Artboards">
          {boards.map(b => <button key={b.id} type="button" title={b.title} aria-pressed={b === selected} onClick={() => select(b)}>
            <Icon name="board" /><span>{b.title}</span></button>)}
        </div>
        {selected && <section key={selected.id}>
          <div className="sld-heading"><strong>Artboard</strong><span title={selected.component}>{selected.component}</span></div>
          <label className="sld-row">Title<span className="sld-field"><DraftText label="Title" value={selected.title} change={title => patch({ title })} /></span></label>
          {(['width', 'height', 'x', 'y'] as const).map(key => {
            const label = key[0].toUpperCase() + key.slice(1);
            const size = key === 'width' || key === 'height';
            return <div className="sld-row" key={key}>{label}<Numeric label={label} value={selected[key]} min={size ? 1 : -100_000}
              max={size ? 8192 : 100_000} step={1} unit="px" onValue={n => patch({ [key]: n })} /></div>;
          })}
        </section>}
        <section><button className="sld-link" type="button" onClick={() => setTab('Options')}>Edit options <span>→</span></button></section>
      </>}
      {current === 'Options' && <>
        <OptionGroup title="Shared" definitions={model.options} values={model.values} change={setShared} />
        {selected && <OptionGroup key={selected.id} title={model.explicit ? selected.title : 'Preview'} definitions={local}
          values={selected.options} change={options => patch({ options })} />}
        {!Object.keys(local).length && <section className="sld-empty">
          {selected ? (model.explicit ? `${selected.title} has no local options.` : 'This preview has no options.') : 'Select an artboard to edit its options.'}
        </section>}
      </>}
    </div>
  </aside>;
}
