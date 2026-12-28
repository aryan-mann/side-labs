import { useKV } from '@artifacts/kv';

const cabin = 840;
const groceries = 30;

export default function Cabin() {
  const [guests, save, { loading, saving, error }] = useKV('guests', 4);
  if (loading) return <p>Loading…</p>;
  if (error) return <p>Storage unavailable. Reopen to retry.</p>;

  const share = cabin / guests;
  return (
    <Bill guests={guests} share={share} each={share + groceries}
      onChange={save} saving={saving} />
  );
}

const budget = 220;
const ink = '#173d36';
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 } as const;
const step = {
  width: 44, height: 44, borderRadius: '50%', border: 'none', padding: 0,
  backgroundColor: ink, color: 'white', fontSize: 26, lineHeight: 1,
};

type BillProps = {
  guests: number;
  share: number;
  each: number;
  onChange: (guests: number) => Promise<boolean>;
  saving: boolean;
};

function Bill({ guests, share, each, onChange, saving }: BillProps) {
  const over = each > budget;

  return (
    <main style={{ display: 'flex', flexWrap: 'wrap', maxWidth: 880, margin: 'auto', overflow: 'hidden',
      borderRadius: 20, backgroundColor: '#fffaf0', color: ink, fontFamily: 'system-ui, sans-serif' }}>
      <Lake />
      <section style={{ flex: '1.3 1 305px', padding: 'clamp(20px, 4vw, 38px)' }}>
        <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 'clamp(31px, 5vw, 46px)', letterSpacing: '-0.045em',
          lineHeight: 1.1, margin: 0 }}>Cabin weekend</h1>
        <p style={{ margin: '7px 0 0', color: '#50695f', fontSize: 17 }}>Budget: ${budget} per person</p>
        <div style={{ ...row, fontSize: 19, fontWeight: 600, marginTop: 24, paddingBottom: 20, borderBottom: '1px solid #d8dacf' }}>
          Guests
          <div style={row}>
            <button aria-label="Remove a guest" disabled={saving || guests === 1} onClick={() => onChange(guests - 1)}
              style={{ ...step, opacity: guests === 1 ? 0.35 : 1 }}>−</button>
            <strong style={{ width: 35, textAlign: 'center', fontSize: 23 }}>{guests}</strong>
            <button aria-label="Add a guest" disabled={saving || guests === 8} onClick={() => onChange(guests + 1)}
              style={{ ...step, opacity: guests === 8 ? 0.35 : 1 }}>+</button>
          </div>
        </div>
        <div style={{ display: 'grid', gap: 12, marginBottom: 18, paddingBlock: 20, fontSize: 17,
          borderBottom: '1px solid #d8dacf' }}>
          <div style={row}><span>Cabin <span style={{ color: '#597169' }}>· ${cabin} ÷ {guests}</span></span><strong>${share}</strong></div>
          <div style={row}><span>Groceries per guest</span><strong>${groceries}</strong></div>
        </div>
        <div role="status" style={{ ...row, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 18 }}><strong style={{ fontSize: 'clamp(32px, 9vw, 42px)', letterSpacing: '-0.05em' }}>${each}</strong> each</span>
          <strong style={{ fontSize: 'clamp(13px, 4vw, 15px)', padding: '8px 11px', borderRadius: 20,
            color: over ? '#92381d' : '#1d5439', backgroundColor: over ? '#ffe2cf' : '#d3edcc' }}>
            ${Math.abs(each - budget)} {over ? 'over' : 'under'} budget
          </strong>
        </div>
      </section>
    </main>
  );
}

// An illustration made from plain boxes, so the app doesn't need images or network access.
function Lake() {
  const pine = '#123d39';
  const light = '#ffe5a1';
  const water = '#39817b';
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);
  const shape = (x: number, y: number, width: number, height: number, fill: string, extra = {}) => (
    <div style={{ display: 'flex', height: 0 }}>
      <div style={{ flex: 'none', marginLeft: x, marginTop: y, width, height, backgroundColor: fill, ...extra }} />
    </div>
  );
  const peak = (x: number, base: number, w: number, h: number, color: string) =>
    shape(x - w, base - h, 0, 0, 'transparent', {
      border: `${w}px solid transparent`, borderBottom: `${h}px solid ${color}`, marginTop: base - h - w,
    });
  const tree = (x: number, y: number, h: number, color: string) => <div key={x}>
    {shape(x - 2, y - h / 2, 4, h / 2, color)}
    {peak(x, y - h * 0.09, h * 0.2, h * 0.55, color)}
    {peak(x, y - h * 0.3, h * 0.16, h * 0.48, color)}
    {peak(x, y - h * 0.51, h * 0.12, h * 0.49, color)}
  </div>;
  return (
    <div aria-hidden="true" style={{ display: 'flex', flex: '1 1 255px', alignItems: 'center', justifyContent: 'center',
      minHeight: 255, overflow: 'hidden', backgroundColor: '#f69f70' }}>
      <div style={{ flex: 'none', width: 500, height: 0 }}>
        {shape(0, -220, 500, 236, '#f69971')}
        {shape(0, -153, 500, 185, '#ffb478')}
        {shape(0, -119, 500, 140, '#ffcb83')}
        {shape(0, -78, 500, 100, '#ffdc99')}
        {shape(241, -139, 97, 97, '#fff1bc', { borderRadius: '50%' })}
        {shape(137, -114, 65, 4, '#ffe5a1', { borderRadius: 5, boxShadow: '48px -7px #ffe5a1, 170px 16px #fff1bc' })}
        {peak(265, 12, 142, 94, '#b47060')}
        {peak(395, 23, 165, 136, '#75566a')}
        {peak(141, 27, 193, 160, '#60536b')}
        {peak(141, -94, 47, 39, '#ffe4b4')}
        {peak(60, 29, 215, 120, '#334f59')}
        {peak(487, 36, 215, 109, '#284f50')}
        {shape(0, 10, 500, 250, water)}
        {shape(0, 11, 500, 20, '#74a998')}
        {shape(129, 8, 225, 2, '#ffd58b')}
        {shape(135, -167, 34, 3, '#ffdc99', { borderRadius: 4, boxShadow: '29px 5px #ffdc99, 255px 19px #ffdc99' })}
        {range(12).map(i => <div key={i}>{shape(258 + (i * 17) % 41, 16 + i * 9, 13 + (i * 29) % 38, 2, light)}</div>)}
        {shape(52, 25, 220, 35, '#285957', { borderRadius: '60%' })}
        {[80, 118, 136, 161, 188, 239, 255].map((x, i) => tree(x, 43, [180, 100, 75, 118, 87, 61, 86][i], '#1d4d46'))}
        {shape(0, 38, 275, 20, pine, { borderRadius: '0 100% 0 0' })}
        {shape(0, 56, 301, 7, pine, { borderRadius: 8 })}
        {shape(209, -44, 10, 50, '#522f33')}
        {peak(221, 54, 48, 90, '#d55730')}
        {shape(181, -36, 40, 90, '#d55730')}
        {peak(181, 54, 48, 90, '#ffe097')}
        {peak(181, 54, 43, 81, '#6f382b')}
        {shape(175, 21, 13, 33, '#ed8b37')}
        {shape(184, 35, 2, 2, '#662f23')}
        {shape(227, 54, 38, 2, '#ad3c25')}
        {shape(175, 1, 12, 12, light, { boxShadow: '-15px 28px #ffce68, 15px 28px #ffce68' })}
        {shape(100, 67, 99, 3, '#174944', { boxShadow: '42px 6px #286461, 81px 15px #ffc877, 52px 24px #275d58' })}
        {shape(169, 78, 31, 3, '#ffbf6b', { boxShadow: '4px 10px #ffcb83,-16px 20px #ffa65e,15px 25px #ffd991' })}
        {shape(0, 124, 500, 200, '#246461', { borderRadius: '65% 35% 0 0' })}
        {shape(130, 158, 72, 2, water, { boxShadow: '105px -7px #39817b, 68px 18px #39817b' })}
        {shape(230, 145, 336, 160, pine, { borderRadius: '100% 0 0 0' })}
        {[309, 352, 386, 422].map((x, i) => tree(x, 185, [103, 167, 248, 180][i], pine))}
        {tree(77, 210, 139, pine)}
      </div>
    </div>
  );
}
