import { useState } from 'react';
import { useOptions } from '@artifacts/options';

// One portable source file. The host supplies page-wide choices as ordinary props.
type Brand = { accent: string; product: string };
type HeaderOptions = { title: string; size: number; style: 'Editorial' | 'Compact'; showCount: boolean };
const ink = '#151815';
const paper = '#f7f6ef';
const muted = '#71756c';
const line = '1px solid #d8d9cf';
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } as const;
const label = { fontSize: 13, fontFamily: 'monospace', letterSpacing: '0.05em' };
const sheet = { backgroundColor: paper, color: ink, padding: '34px 40px', minHeight: '100vh', fontFamily: 'system-ui' };
const chip = { border: 'none', padding: '10px 18px', fontWeight: 600, fontSize: 16, borderRadius: 30, color: ink };
const notes = [
  ['Field recordings', 'A little rain comes through between the voices.', 'Today'],
  ['A slower kind of city', 'Save the map of the old canal for Saturday.', 'Dec 18'],
  ['Reading group', 'What stays with us when the book is closed?', 'Dec 12'],
];
function Mast({ product, number, light = false }: {product: string; number: string; light?: boolean}) {
  return <div style={{...row, ...label, borderBottom: light ? '1px solid #484a45' : line, paddingBottom: 18}}>
    <strong>{product.toUpperCase()} / NOTES</strong><span>{number}</span>
  </div>;
}
export function Header({ accent, product }: Brand) {
  const { title, size, style, showCount } = useOptions<HeaderOptions>({
    title: 'Notes', size: { value: 76, min: 36, max: 92, step: 2 }, style: ['Editorial', 'Compact'], showCount: true,
  });
  const [created, setCreated] = useState(0);
  const compact = style === 'Compact';
  return <main style={sheet}>
    <Mast number="01  /  LIBRARY" product={product} />
    <div style={{...row, margin: '28px 0 24px'}}>
      <div style={{...row, gap: 16}}>
        <h1 style={{fontFamily: compact ? 'system-ui' : 'Georgia', fontWeight: compact ? 650 : 400, fontSize: compact ? size * .74 : size, letterSpacing: '-.055em', lineHeight: 1.1, margin: 0}}>{title}</h1>
        {showCount && <span style={{...label, color: muted}}>{32+created}</span>}
      </div>
      <button data-designId="new-note" data-designTitle="New note" style={{...chip, backgroundColor: accent}} onClick={() => setCreated(n=>n+1)}>+ New note</button>
    </div>
    {notes.slice(0, 2).map(([name, text, date]) => <div key={name} style={{...row, padding: '18px 0', borderTop: line}}>
      <div><strong style={{fontSize: 19}}>{name}</strong><div style={{color: muted, marginTop: 5, fontSize: 15}}>{text}</div></div>
      <small style={{color: muted}}>{date}</small>
    </div>)}
  </main>;
}
export function Scope({accent, product}: Brand) {
  const { variant, showCounts } = useOptions({variant:['Chips', 'Tabs'], showCounts: true});
  const [active,setActive] = useState(0);
  return <main style={{...sheet, backgroundColor: ink, color: paper}}>
    <Mast number="02  /  SCOPE" product={product} light />
    <h1 style={{fontFamily: 'Georgia', fontSize: 47, fontWeight: 400, margin:'35px 0 26px', letterSpacing: '-.04em'}}>Find a thread.</h1>
    <div style={{display: 'flex', gap: 10}}>{['All','Pinned','Daily','Ideas'].map((name,i) => <button key={name} onClick={()=>setActive(i)}
      style={{...chip, backgroundColor: variant === 'Tabs' ? 'transparent' : active===i ? accent : '#30322f', borderRadius: variant === 'Tabs' ? 0 : 40,
        borderBottom:variant === 'Tabs' && active===i ? `2px solid ${accent}` : 'none', color:active===i && variant !== 'Tabs' ? ink : paper}}>
      {name}{showCounts ? '  '+[32,3,12,7][i] : ''}</button>)}</div>
    <div style={{marginTop: 38, borderTop:'1px solid #484a45', paddingTop:24}}>
      <strong style={{fontSize:22}}>{notes[active%3][0]}</strong><div style={{marginTop:8,color:'#c3c5be'}}>{notes[active%3][1]}</div>
    </div>
  </main>;
}
export function Focus({accent, product}: Brand) {
  const { heading, lines } = useOptions({heading:'Field recordings', lines:{value:31,min:12,max:48}});
  const [playing,setPlaying] = useState(false);
  return <main style={{...sheet, backgroundColor:accent}}>
    <Mast number="03  /  FOCUS" product={product}/>
    <h1 style={{fontFamily:'Georgia',fontSize:52, margin:'36px 0 8px',fontWeight:400,letterSpacing:'-.045em'}}>{heading}</h1>
    <div style={{...label}}>PORTLAND &nbsp; / &nbsp; 06:32 AM</div>
    <div style={{...row, backgroundColor:ink, padding:24, borderRadius:18, marginTop:42}}>
      <button data-designId="playback" data-designTitle="Playback" style={{...chip,backgroundColor:paper}} onClick={()=>setPlaying(!playing)}>{playing?'Pause':'Play'}</button>
      <div style={{...row, flex:1, gap:4, height:64}}>
        {Array.from({length:lines},(_,i)=><span key={i} style={{width:6,borderRadius:8,height:6+Math.round(Math.abs(Math.sin(i*.43)*Math.cos(i*1.7))*56),backgroundColor:i<(playing?lines*.7:lines*.32)?accent:'#767974'}}/>)}
      </div><span style={{...label,color:paper}}>2:38</span>
    </div>
  </main>;
}
export function Actions({accent,product}:Brand){
  const { roundness }=useOptions({roundness:{value:12,min:0,max:30}});
  const [pinned,setPinned]=useState(false);
  return <main style={sheet}>
    <Mast number="04  /  ACTIONS" product={product}/>
    <div style={{...row,margin:'36px 0 28px'}}><span style={{...label,color:muted}}>CURRENT NOTE</span><button data-designId="pin-note" data-designTitle="Pin note" style={{...chip,backgroundColor:pinned?accent:'#e6e6de'}} onClick={()=>setPinned(!pinned)}>{pinned?'Pinned':'Pin note'}</button></div>
    <div style={{backgroundColor:'#e8e7df',borderRadius:roundness,padding:'22px 26px',borderBottom:`6px solid ${accent}`}}>
      <strong style={{fontSize:27,letterSpacing:'-.04em'}}>Reading group</strong>
      <div style={{fontFamily:'Georgia',marginTop:14,fontSize:23,lineHeight:1.35}}>{notes[2][1]}</div>
    </div>
  </main>;
}

export const setup = {
  options: { product: 'Brainhome', accent: '#d4ed7c' },
  pages: [
    { title: 'Explorations', boards: [
      { component: Header, title: 'Header · Library', width: 660, height: 402 },
      { component: Scope, title: 'Scope · Filter', width: 660, height: 402 },
      { component: Focus, title: 'Focus · Audio note', width: 660, height: 402 },
      { component: Actions, title: 'Actions · Pin', width: 660, height: 402 },
    ] },
    { title: 'Header variants', boards: [
      { component: Header, title: 'A · Editorial', width: 660, height: 402 },
      { component: Header, title: 'B · Compact', width: 660, height: 402, options: { style: 'Compact', size: 60, showCount: false } },
    ] },
  ],
};
