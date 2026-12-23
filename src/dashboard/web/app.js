import { alignSource } from './source-compare.js';

const sections = ['headquarters', 'atlas', 'cases', 'locker', 'lab', 'watch', 'dossier'];
const names = {
  auth: ['001', 'The Midnight Expiry', 'Authentication session expiry boundary'],
  scheduler: ['002', 'The Missing Hour', 'Daily scheduling and daylight-saving drift'],
  billing: ['003', 'The Vanishing February', 'Monthly billing renewal overflow']
};
const order = Object.keys(names);
const view = document.querySelector('#view');
const notice = document.querySelector('#notice');
let data;
let atlasCategory = '';
let lockerCategory = '';
let selection;
const svgNS = 'http://www.w3.org/2000/svg';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const ease = 'cubic-bezier(.22,1,.36,1)';
const motion = () => !reduced.matches && !document.hidden;
const effects = new Set();
let pageObserver, stopInstrument;

function animate(node, frames, time = 340, delay = 0) {
  if (!motion() || !node.animate) return;
  const animation = node.animate(frames, { duration: time, delay, easing: ease, fill: 'backwards' });
  effects.add(animation);
  animation.finished.then(() => effects.delete(animation), () => effects.delete(animation));
  return animation;
}
function tween(ms, tick) {
  let frame, start;
  const draw = time => {
    start ??= time;
    const progress = motion() ? Math.min(1, (time - start) / ms) : 1;
    tick(progress);
    if (progress < 1) frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}
function reveal(root) {
  pageObserver?.disconnect();
  if (!motion()) return;
  let visible = new Set();
  pageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const node = entry.target;
      pageObserver.unobserve(node);
      visible.add(node);
      if (node.classList.contains('watch-list')) node.classList.add('trace-enter');
      if (node.classList.contains('stat-number')) {
        const exact = Number(node.dataset.number);
        const value = node.firstElementChild;
        let cancel;
        const observer = new IntersectionObserver(([record]) => {
          if (!record.isIntersecting && cancel) { cancel(); value.textContent = String(exact); observer.disconnect(); }
        });
        observer.observe(node);
        cancel = tween(540, t => {
          if (!node.isConnected || t === 1) { value.textContent = String(exact); observer.disconnect(); return; }
          value.textContent = String(Math.round(exact * (1 - (1 - t) ** 3)));
        });
        continue;
      }
      animate(node, [{ opacity: .15, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], 510, (visible.size - 1) % 3 * 50);
    }
  }, { threshold: .08 });
  root.querySelectorAll('[data-reveal]').forEach(node => pageObserver.observe(node));
}
function archiveIntro() {
  if (!motion() || location.hash && location.hash !== '#headquarters' || document.activeElement !== document.body) return;
  try { if (sessionStorage.getItem('bureau-intro-v2')) return; sessionStorage.setItem('bureau-intro-v2','1'); } catch { return; }
  const target = 'CHRONOGUARD';
  const word = el('strong','intro-word',target);
  const subtitle = p('THE MIDNIGHT BUREAU','eyebrow intro-subtitle');
  const panel = el('div','intro-lockup',word,subtitle);
  const overlay = el('div','intro',panel);
  const skip = btn('Skip intro ↗', () => finish(true));
  skip.className = 'intro-skip';
  overlay.append(skip);
  document.body.append(overlay);
  performance.mark('bureau-intro-start');
  word.setAttribute('aria-hidden','true');
  let stop, shutter, finished = false;
  function finish(skipped = false) {
    if (finished) return;
    finished = true;
    stop?.(); shutter?.cancel(); overlay.remove();
    performance.mark('bureau-intro-finish');
    document.removeEventListener('keydown',escape);
    document.removeEventListener('visibilitychange',hidden);
    reduced.removeEventListener('change',hidden);
    if (skipped && !document.hidden) document.querySelector('.brand').focus();
  }
  const escape = event => { if (event.key === 'Escape' || event.key === 'Tab') finish(event.key === 'Escape'); };
  const hidden = () => finish();
  document.addEventListener('keydown',escape);
  document.addEventListener('visibilitychange',hidden);
  reduced.addEventListener('change',hidden);
  const glyphs = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  word.textContent = '91Z8F5KQ42D';
  stop = tween(850, t => {
    word.textContent = Array.from(target, (char,i) => t * 1.18 >= (i+1)/target.length ? char : glyphs[(Math.floor(t*36)*7+i*13)%glyphs.length]).join('');
    if (t > .65) subtitle.classList.add('decoded');
    if (t === 1) {
      performance.mark('bureau-intro-decoded');
      const source = word.getBoundingClientRect(), dest = document.querySelector('.brand strong').getBoundingClientRect();
      animate(panel,[{transform:'none'},{transform:`translate(${dest.left-source.left}px,${dest.top-source.top}px) scale(${dest.width/source.width})`,opacity:.35}], 520);
      shutter = animate(overlay,[{clipPath:'inset(0 0 0 0)'},{clipPath:'inset(0 0 100% 0)'}],630,105);
      if (shutter) shutter.finished.then(() => finish(), () => finish()); else finish();
    }
  });
}

document.addEventListener('visibilitychange', () => { if (!motion()) for (const effect of effects) effect.cancel(); });
reduced.addEventListener('change', () => { if (!motion()) for (const effect of effects) effect.cancel(); });

// Evidence never becomes markup, a URL, a CSS rule, or an event handler string.
function el(tag, cls = '', ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
function svg(tag, attrs) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, String(val));
  return node;
}
const p = (value, cls = '') => el('p', cls, value);
const code = value => el('code', '', value);
const stamp = (value, tone = '') => el('span', `stamp ${tone}`, value);
const short = value => value.slice(0, 12);
const category = key => names[key]?.[2] ?? 'Unknown category';
const activeCases = () => data.categories.filter(item => item.count > 0);
const rowsFor = key => data.evidence.filter(item => !key || item.scenario.category === key);
const proposed = key => data.repair?.proposals.find(item => item.category === key);
const format = value => typeof value === 'boolean' ? (value ? 'true · active' : 'false · expired') : value;
const labelFor = value => ({ passed: 'Passed restricted semantic verification', failed: 'Verification failed', unsupported: 'Unsupported', inconclusive: 'Verification inconclusive' })[value] ?? 'Pending verification';
function heading(label, title, description) { return el('header', '', p(label, 'eyebrow'), el('h1', '', title), description && p(description, 'lede')); }
function link(text, target) { const a = el('a', 'action', text); a.href = `#${target}`; return a; }
function btn(text, action) { const b = el('button', '', text); b.type = 'button'; b.addEventListener('click', action); return b; }
function table(headings, rows) {
  const tr = el('tr', '', headings.map(title => { const th = el('th', '', title); th.scope = 'col'; return th; }));
  return el('div', 'table-wrap', el('table', '', el('thead', '', tr), el('tbody', '', rows.map(items => el('tr', '', items.map(item => el('td', '', item)))))));
}
function categorySelect(value, apply) {
  const field = el('select', '', el('option', '', 'All categories'));
  field.firstElementChild.value = '';
  for (const key of order) { const option = el('option', '', category(key)); option.value = key; field.append(option); }
  field.value = value;
  field.addEventListener('change', () => apply(field.value));
  return el('label', '', 'Defect category', field);
}
function overview() {
  const s = data.summary;
  const v = data.verification?.report;
  const enter = btn('Enter the Investigation ↓', () => {
    const field = document.querySelector('#field-brief');
    field.focus({preventScroll:true}); field.scrollIntoView({behavior:motion()?'smooth':'auto'});
  });
  enter.className = 'primary magnetic';
  enter.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') animate(enter,[{transform:'translateX(0)'},{transform:'translateX(5px)'},{transform:'translateX(0)'}],410); });
  const title = el('h1','hero-title', ['The future','is not','innocent.'].map(line => el('span','headline-mask',el('span','',line))), el('span','sr-only','The future is not innocent.'));
  for (const line of title.querySelectorAll('.headline-mask')) line.setAttribute('aria-hidden','true');
  const hero = el('section','hero',el('div','hero-copy',p('EXHIBIT 01  /  THE FRACTURE OF TIME','eyebrow'),title,
    p("Investigating tomorrow's failures, tonight.",'hero-tag'),
    p('An autonomous temporal testing agent that investigates future software failures, generates repair proposals and independently verifies supported fixes.','hero-explanation'),enter),heroInstrument(),
    el('div','hero-index',p(`01 ／ ${data.range.from} — ${data.range.to}`,'mono'),p(`SEED ${data.seed} / ${data.trail[0].status.toUpperCase()}`,'mono')));
  const metric = (n,label,suffix='') => {
    const digit = el('span','stat-number',el('span','',n ?? '—'));
    if (typeof n === 'number') {
      digit.dataset.number=String(n);
      digit.dataset.reveal='';
      digit.setAttribute('aria-hidden','true');
    }
    return el('div','stat',el('strong','',digit,suffix && el('small','stat-denominator',suffix)),p(label,'eyebrow'),typeof n === 'number' && el('span','sr-only',`${n}${suffix}`) || null);
  };
  const stats = el('div','stat-strip',metric(s?.totalScenarios,'Scenarios examined'),metric(s?.failedScenarios,'Mismatch reproductions'),metric(s ? activeCases().length : null,'Distinct categories'),metric(v?.passed,'Restricted authentication verification checks passed',v ? `/${v.planned}`:''));
  const brief = chapter('02 ／ FIELD BRIEF','What the record shows',stats,
    p(s ? `${s.passedScenarios} passing scenarios · ${s.unsupportedScenarios} unsupported · ${s.executionErrors} execution errors. Reproductions are not independent defects.` : 'No completed detection report is available.','lede'),
    p(`Detection ${data.selection.detection}`,'meta'));
  brief.id='field-brief'; brief.tabIndex=-1;
  const exact = data.verification?.controls.find(item=> item.label==='Exact expiry');
  const finding = exact ? el('div','findings',el('div','',p('Original at exact expiry','eyebrow'),el('strong','warning',format(exact.original))),el('div','',p('Candidate at exact expiry','eyebrow'),el('strong','good',format(exact.candidate))),p(`Independent oracle: ${format(exact.expected)}. Stored restricted semantic control; no patch applied.`,'lede')) : p('No linked exact-expiry verification control is available.','lede');
  const findings = chapter('04 ／ FORENSIC FINDINGS','At the very last millisecond',finding,v && p(labelFor(v.verdict),'meta'),link('Open the Laboratory ↗','lab'));
  brief.classList.add('chapter-compact');
  findings.classList.add('chapter-compact');
  const scopedLinks = Array.from(document.querySelectorAll('[data-dashboard-extra]:not([hidden])'), item => {
    const anchor = el('a','action',item.querySelector('span').firstChild.textContent);
    anchor.href = item.getAttribute('href');
    return anchor;
  });
  const scopes = scopedLinks.length ? chapter('EXHIBIT INDEX','Choose an evidence scope',
    p('Headquarters shows the selected detection, reproduction archive and linked proposal checks. The other dossiers use separate saved records; their counts are not combined.','lede'),
    el('div','tools',...scopedLinks)) : null;
  return el('div','editorial',hero,scopes,brief,chapter('03 ／ OPEN CASES','Three files from the future',caseGallery()),
    findings,
    chapter('05 ／ MORNING DOSSIER','The night, on record.',p('A printable intelligence report containing the selected investigation, evidence and limits.','lede'),link('Open the Morning Dossier ↗','dossier')));
}
function chapter(index,title,...items) {
  const content=el('section','chapter',p(index,'eyebrow'),el('h2','',title),...items);
  content.dataset.reveal='';
  return content;
}
function heroInstrument() {
  const art=svg('svg',{viewBox:'0 0 560 560',class:'hero-instrument','aria-hidden':'true'});
  const circle=(r,cls)=>svg('circle',{cx:280,cy:280,r,class:cls});
  const defs=svg('defs',{});
  const gradient=(id,stops,radial=false)=>{
    const g=svg(radial?'radialGradient':'linearGradient',radial?{id,cx:'.38',cy:'.26',r:'.72'}:{id,x1:'.12',y1:0,x2:'.86',y2:1});
    for(const [offset,color] of stops)g.append(svg('stop',{offset,'stop-color':color}));
    defs.append(g);
  };
  gradient('metal',[[0,'#e8d6a0'],[.13,'#6b532d'],[.25,'#be985b'],[.49,'#483820'],[.68,'#d8b77d'],[.84,'#775f36'],[1,'#241d11']]);
  gradient('bevel',[[0,'#f4deb2'],[.23,'#876a3e'],[.55,'#24190e'],[.82,'#c8a46b'],[1,'#352a18']]);
  gradient('face',[[0,'#485140'],[.42,'#252e24'],[.78,'#171e18'],[1,'#0c120f']],true);
  gradient('hub-metal',[[0,'#fbdf99'],[.3,'#aa8051'],[.64,'#40301d'],[.88,'#8f6d41'],[1,'#30251a']],true);
  art.append(defs);
  const plate=svg('g',{class:'machine-plate'});
  plate.append(svg('circle',{cx:280,cy:288,r:154,fill:'#070a07'}),svg('circle',{cx:280,cy:280,r:154,fill:'url(#face)',stroke:'url(#bevel)','stroke-width':5}));
  for(let i=0;i<18;i++){
    const a=i*Math.PI/9;
    const x=280+144*Math.cos(a),y=280+144*Math.sin(a);
    plate.append(svg('circle',{cx:x,cy:y,r:3,fill:'url(#hub-metal)'}),svg('path',{d:`M${x-1.6} ${y+1.1}l3.2 -2.2`,stroke:'#302418','stroke-width':.8}));
  }
  for(const r of [35,49,64,95,124,136])plate.append(circle(r,'machine-ring'));
  const dial=svg('g',{class:'machine-dial'});
  for (const r of [80,112,148,185,213,246,260]) dial.append(circle(r,'machine-ring'));
  for (let n=0;n<120;n++) {
    const angle=n*3*Math.PI/180, r=n%10===0?225:n%5===0?236:243;
    dial.append(svg('line',{x1:280+r*Math.sin(angle),y1:280-r*Math.cos(angle),x2:280+250*Math.sin(angle),y2:280-250*Math.cos(angle),class:n%10===0?'major':'minor'}));
  }
  for (let i=0;i<12;i++) {
    const a=i*Math.PI/6;
    const label=svg('text',{x:280+202*Math.sin(a),y:284-202*Math.cos(a),'text-anchor':'middle'});
    label.textContent=String(i||12).padStart(2,'0'); dial.append(label);
  }
  const orbit=svg('g',{class:'machine-orbit'});
  orbit.append(svg('ellipse',{cx:280,cy:280,rx:252,ry:87,transform:'rotate(-27 280 280)',class:'machine-ring'}),svg('path',{d:'M42 280H518M280 42V518',class:'minor'}));
  const hand=svg('g',{class:'machine-hand'});
  hand.append(svg('path',{d:'M280 311V107 M258 280H375 M275 119l5-12 5 12',class:'engraved',pathLength:1}),circle(9,'hub'));
  const fracture=(d,cls,width)=>{
    const component=svg('g',{class:cls});
    for(const [stroke,w,offset] of [['#070a07',width+4,7],['url(#bevel)',width+2,0],['url(#metal)',width,0],['#e4c88c',1,0]]){
      component.append(svg('path',{d,fill:'none',stroke,'stroke-width':w,transform:`translate(0 ${offset})`}));
    }
    return component;
  };
  const segmentA=fracture('M76 315A207 207 0 0 1 350 87','fracture-a',26);
  const segmentB=fracture('M366 91A210 210 0 0 1 478 359','fracture-b',30);
  const segmentC=fracture('M468 379A208 208 0 0 1 85 352','fracture-c',22);
  const armillary=fracture('M37 318C52 399 470 339 522 233C572 128 177 165 65 255','fracture-orbit',14);
  const counterweight=svg('g',{class:'machine-weight'});
  counterweight.append(svg('path',{d:'m240 280 40-15 64 10 57-11-11 17-46 5-65 7z',fill:'url(#metal)',stroke:'#c7a56f'}),svg('circle',{cx:280,cy:280,r:18,fill:'url(#hub-metal)',stroke:'#ae8c53'}));
  art.append(plate,dial,segmentA,segmentB,segmentC,orbit,armillary,counterweight,hand);
  const label=el('figcaption','eyebrow','FIG. 01 ／ FRACTURED ARMILLARY · ARTWORK, NOT A LIVE CLOCK');
  const figure=el('figure','hero-figure',art,label);
  figure.addEventListener('pointermove',event=>{
    if (!motion() || event.pointerType!=='mouse') return;
    const r=figure.getBoundingClientRect();
    const x=(event.clientX-r.left-r.width/2)/24,y=(event.clientY-r.top-r.height/2)/24;
    orbit.setAttribute('transform',`translate(${x} ${y})`);
    plate.setAttribute('transform',`translate(${-x/3} ${-y/3})`);
  });
  figure.addEventListener('pointerleave',()=>{orbit.removeAttribute('transform');plate.removeAttribute('transform');});
  return figure;
}
function activateHero(root) {
  const art=root.querySelector('.hero-instrument');
  if (!art) return;
  root.querySelectorAll('.headline-mask > span').forEach((line,i)=>animate(line,[{transform:'translateY(110%)'},{transform:'translateY(0)'}],720,80+i*76));
  root.querySelectorAll('.hero-index p,.hero-tag,.hero-explanation').forEach((line,i)=>animate(line,[{opacity:0,transform:'translateY(9px)'},{opacity:1,transform:'none'}],460,i*85));
  let frame, visible=false;
  const draw=()=>{
    frame=undefined;
    if (!visible || !motion()) return;
    const offset=Math.min(innerHeight,Math.max(0,-art.closest('.hero').getBoundingClientRect().top));
    art.querySelector('.machine-dial').setAttribute('transform',`rotate(${offset/19} 280 280)`);
    art.querySelector('.machine-hand').setAttribute('transform',`rotate(${29+offset/6} 280 280)`);
    const t=Math.min(1,offset/Math.max(1,innerHeight*.68));
    for(const [name,x,y,r] of [['fracture-a',-87,-54,-19],['fracture-b',84,-68,24],['fracture-c',4,101,-19],['fracture-orbit',66,30,-13],['machine-weight',-20,-49,64]]){
      art.querySelector(`.${name}`).setAttribute('transform',`translate(${x*t} ${y*t}) rotate(${r*t} 280 280)`);
    }
  };
  const scroll=()=>{ if (visible && motion() && frame===undefined) frame=requestAnimationFrame(draw); };
  const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;scroll();});
  observer.observe(art);
  window.addEventListener('scroll',scroll,{passive:true});
  stopInstrument=()=>{observer.disconnect();window.removeEventListener('scroll',scroll);if(frame!==undefined)cancelAnimationFrame(frame);};
}
function detailsFor(item) {
  const s = item.scenario;
  return el('div','panel',p(`${category(s.category)} · ${s.simulatedAt} · ${s.timeZone}`, 'meta'),
    p(`Expected: ${format(item.expected)}`,'good'), p(`Observed: ${format(item.actual)}`, 'warning'),
    el('pre','',JSON.stringify(s.input,null,2)),p(`Scenario ${s.id}\nFingerprint ${item.fingerprint}`,'meta'));
}
function atlas() {
  const holder = el('div');
  const yearField=el('select','','');
  const all=el('option','','Full investigation'); all.value=''; yearField.append(all);
  for(let year=Number(data.range.from.slice(0,4));year<=Number(data.range.to.slice(0,4));year++) {
    const option=el('option','',year); option.value=String(year); yearField.append(option);
  }
  let currentDate;
  yearField.addEventListener('change',draw);
  const filters = el('div','tools',el('label','','Calendar range',yearField),categorySelect(atlasCategory, value => { atlasCategory = value; selection = undefined; draw(); }));
  function draw() {
    const year=yearField.value;
    const items = rowsFor(atlasCategory).filter(item=>!year || item.scenario.simulatedAt.startsWith(year));
    const grouped = new Map();
    for (const item of items) {
      const day = item.scenario.simulatedAt.slice(0,10);
      if (!grouped.has(day)) grouped.set(day, []);
      grouped.get(day).push(item);
    }
    const plot = svg('svg', { viewBox: '0 0 360 360', class: 'dial', role: 'group', 'aria-label': 'Chronoscope: failure markers by UTC date and defect category' });
    for (const r of [80, 96, 117, 138, 158]) plot.append(svg('circle', { cx:180, cy:180, r, class:'ring' }));
    for (let tick = 0; tick < 48; tick++) {
      const angle = tick / 48 * Math.PI * 2;
      plot.append(svg('line', { x1:180+149*Math.sin(angle), y1:180-149*Math.cos(angle), x2:180+158*Math.sin(angle), y2:180-158*Math.cos(angle), class:'axis' }));
    }
    const center = svg('text', { x:180,y:179,'text-anchor':'middle',class:'dial-date' }); plot.append(center);
    const zone = svg('text', { x:180,y:196,'text-anchor':'middle' }); zone.textContent = 'UTC CALENDAR'; plot.append(zone);
    const dayMs=86400000;
    const yearStart=`${year}-01-01`, yearEnd=`${year}-12-31`;
    const firstDay=year && yearStart>data.range.from ? yearStart : data.range.from;
    const lastDay=year && yearEnd<data.range.to ? yearEnd : data.range.to;
    // Scheduler anchors are local dates, so a UTC record can fall outside the requested span.
    const start=Math.min(Date.parse(firstDay),...Array.from(grouped.keys(),day=>Date.parse(day)));
    const end=Math.max(Date.parse(lastDay),...Array.from(grouped.keys(),day=>Date.parse(day)));
    const span=end-start+dayMs;
    const angleFor=date=>(Date.parse(date)-start)/span*2*Math.PI;
    for (let tick=0;tick<12;tick++) {
      const a=tick*2*Math.PI/12;
      const mark=svg('text',{x:180+169*Math.sin(a),y:183-169*Math.cos(a),'text-anchor':'middle',class:'calendar-tick'});
      mark.textContent=new Date(start+Math.floor(tick*span/12/dayMs)*dayMs).toISOString().slice(5,10);plot.append(mark);
    }
    const needle=svg('line',{x1:180,y1:108,x2:180,y2:32,class:'dial-needle'});plot.append(needle);
    const scrub=el('input');scrub.type='range';scrub.min='0';scrub.max=String((end-start)/dayMs);scrub.step='1';
    scrub.addEventListener('input',()=>select(new Date(start+Number(scrub.value)*dayMs).toISOString().slice(0,10)));
    const linear = el('div','date-list');
    const detail = el('div','selected-evidence');
    const markers = [], dates = [];
    const select = (date, item=grouped.get(date)?.[0]) => {
      currentDate=date; selection=item;
      center.textContent=date;
      const degrees=(angleFor(date)*180/Math.PI).toFixed(2);
      const old=needle.dataset.angle??degrees;
      needle.dataset.angle=degrees;
      needle.setAttribute('transform',`rotate(${degrees} 180 180)`);
      needle.getAnimations().forEach(animation=>animation.cancel());
      animate(needle,[{transform:`rotate(${old}deg)`},{transform:`rotate(${degrees}deg)`}],210);
      scrub.value=String((Date.parse(date)-start)/dayMs);
      scrub.setAttribute('aria-valuetext',date);
      for (const [key, marker] of markers) { marker.classList.toggle('selected', key === date); marker.setAttribute('aria-pressed',String(key === date)); }
      for (const [key, button] of dates) button.setAttribute('aria-pressed',String(key === date));
      const choices = el('div','tools');
      for (const entry of grouped.get(date) ?? []) {
        const button = btn(`${entry.scenario.category} / ${short(entry.fingerprint)}`, () => {
          select(date, entry);
          detail.querySelector('button[aria-pressed="true"]')?.focus();
        });
        button.setAttribute('aria-pressed', String(item.fingerprint === entry.fingerprint)); choices.append(button);
      }
      detail.replaceChildren(el('h3','',date), choices, item ? detailsFor(item) : p('No recorded mismatches on this date for these filters.','lede'));
    };
    for (const [date, records] of grouped) {
      const angle=angleFor(date);
      const caption=`${date} · ${records.length} ${records.length===1?'record':'records'}`;
      for (const [index,key] of order.entries()) {
        const track=records.filter(record=>record.scenario.category===key);
        if (!track.length) continue;
        const radius=96+index*21;
        const marker=svg('circle',{cx:180+radius*Math.sin(angle),cy:180-radius*Math.cos(angle),r:Math.min(6,2.5+Math.sqrt(track.length)),class:`marker track-${key}`,tabindex:0,role:'button','aria-label':`${date}, ${category(key)}, ${track.length} records`});
        const title=svg('title',{});title.textContent=`${date} / ${key} / ${track.length}`;marker.append(title);
        const pick=()=>select(date,track[0]);
        marker.addEventListener('click',pick);
        marker.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();pick();}});
        markers.push([date,marker]);plot.append(marker);
      }
      const button=btn(caption,()=>select(date));dates.push([date,button]);linear.append(button);
    }
    const retained=selection && items.includes(selection)?selection:undefined;
    const date=currentDate && Date.parse(currentDate)>=start && Date.parse(currentDate)<=end ? currentDate : items[0]?.scenario.simulatedAt.slice(0,10) ?? firstDay;
    select(date,retained?.scenario.simulatedAt.slice(0,10)===date ? retained : undefined);
    holder.replaceChildren(el('div','atlas-grid',el('div','dial-frame',plot,el('label','scrubber','Scrub UTC date',scrub)),
      el('div','atlas-ledger',p('INNER → OUTER TRACK','eyebrow'),el('ul','track-legend',order.map(key=>el('li',`track-${key}`,category(key)))),
        el('h3','','Chronological index'),items.length?linear:p('No dated reproductions in this range.','lede'),detail)),
      el('details','folder',el('summary','','Tabular timeline alternative'),el('div','folder-body',evidenceTable(items))));
    animate(plot,[{opacity:.35,transform:'scale(.975)'},{opacity:1,transform:'none'}],330);
  }
  draw();
  return el('div','',heading('02 / INCIDENT ATLAS','The Chronoscope', `${data.range.from} — ${data.range.to}. Markers use UTC dates; evidence retains its IANA zone. One marker can contain multiple reproductions.`),filters,holder);
}
function caseArt(key) {
  const paths={
    auth:'M120 25v12m0 86v12M65 80h12m86 0h12M120 80V48m0 32 24 12M113 105a7 7 0 1 1 14 0l4 15h-22z',
    scheduler:'M42 100c42 29 124 11 158-40S164 26 120 51 69 125 42 100zM120 80V46m0 34 33 14m-33-14 18-35M32 42v16m-8-8h16m157 64v16m-8-8h16',
    billing:'M66 41h108v88H66zM66 62h108M89 32v18m62-18v18M82 79h75m-75 16h75m-75 16h44m-29-35v40m22-40v40m22-40v20M148 107l11 11m0-11-11 11'
  };
  const art=svg('svg',{viewBox:'0 0 240 160',class:'case-art','aria-hidden':'true'});
  art.append(svg('path',{d:'M20 80h200M120 18v124',class:'datum'}),svg('circle',{cx:120,cy:80,r:55,class:'datum'}),svg('path',{d:paths[key],pathLength:1,class:'case-engraving'}));
  return art;
}
function caseState(key, items) {
  const proposal=proposed(key), verdict=key==='auth' && proposal && data.verification?.report?.verdict;
  return !items.length?'No reproduced mismatch':verdict?labelFor(verdict):proposal?'Proposed · Pending verification':'Unresolved';
}
function caseGallery() {
  return el('div','folder-gallery',order.map(key=>{
    const [n,title,sub]=names[key], items=rowsFor(key);
    const card=el('a',`case-object case-${key}`,el('span','case-sheet','Evidence folio / '+n),el('span','case-tab','CASE '+n),
      el('div','case-cover',caseArt(key),el('h3','',title),p(sub),p(`${items.length} reproductions`,'mono'),stamp(caseState(key,items))));
    card.href=`#cases/${key}`;
    return card;
  }));
}
function cases(open) {
  if (!order.includes(open)) return el('div','',heading('03 / CASE FILES','Files from the future','Open a folder to review the investigation.'),caseGallery());
  const [n,title,sub]=names[open], items=rowsFor(open), proposal=proposed(open);
  return el('article','case-detail',link('← Back to Case Files','cases'),el('div','case-brief',heading(`CASE ${n} / INVESTIGATION FILE`,title,sub),caseArt(open)),
    stamp(caseState(open,items)),items.length ? p(`${items.length} reproductions between ${items[0].scenario.simulatedAt.slice(0,10)} and ${items.at(-1).scenario.simulatedAt.slice(0,10)} UTC.`) : p('No evidence for this category in the selected run.'),
    proposal ? p(`Proposed root cause: ${proposal.cause}`) : p('No related repair proposal on file.'),proposal && p(proposal.explanation),proposal && link('Open repair workspace ↗','lab'),
    open==='auth' && proposal && data.verification ? verificationBlock() : null,
    p('No repair has been applied. Restricted verification does not establish deployed behavior.','lede'),el('h2','','Reproduction evidence'),evidenceTable(items));
}
function exhibit(item) {
  const { scenario, fingerprint } = item;
  const date = el('time','exhibit-date',scenario.simulatedAt.slice(0,10));
  date.dateTime = scenario.simulatedAt;
  const copyStatus = el('span','meta');
  copyStatus.setAttribute('role','status');
  const copy = btn('Copy full fingerprint',async () => {
    try {
      await navigator.clipboard.writeText(fingerprint);
      copyStatus.textContent = 'Fingerprint copied.';
    } catch {
      copyStatus.textContent = 'Clipboard unavailable. Select and copy the full value above.';
    }
  });
  copy.className = 'exhibit-copy';
  const fingerprintDetails = el('details','exhibit-fingerprint',
    el('summary','', 'Fingerprint ',code(`${short(fingerprint)}…`)),
    el('div','fingerprint-body',code(fingerprint),el('div','fingerprint-actions',copy,copyStatus)));
  const result = (label,value,tone) => el('div','',el('dt','eyebrow',label),el('dd',tone,code(format(value))));
  return el('article','exhibit',
    el('div','exhibit-heading',date,el('h2','',category(scenario.category)),p(`${scenario.simulatedAt} · ${scenario.timeZone}`,'meta')),
    el('dl','exhibit-results',result('Expected result',item.expected,'good'),result('Observed result',item.actual,'warning')),
    el('section','exhibit-input',el('h3','eyebrow','Reproduction input'),el('pre','',JSON.stringify(scenario.input,null,2))),
    p(`Scenario ${scenario.id}`,'meta'),fingerprintDetails);
}
function locker() {
  const input = el('input'); input.type = 'search'; input.placeholder = 'Date, fingerprint, input or outcome';
  const status = p('', 'meta'); status.setAttribute('aria-live', 'polite');
  const archive = el('div','evidence-index'), inspector=el('aside','evidence-inspector');
  const catalogueNumbers = new Map(data.evidence.map((item,i)=>[item,String(i+1).padStart(3,'0')]));
  archive.setAttribute('role','group');
  archive.setAttribute('aria-label','Evidence catalogue records');
  inspector.setAttribute('aria-label','Selected exhibit');
  const refresh = () => {
    const query = input.value.toLowerCase().trim();
    const items = rowsFor(lockerCategory).filter(item => !query || `${category(item.scenario.category)} ${JSON.stringify(item)}`.toLowerCase().includes(query));
    let buttons=[];
    const pick=item=>{
      for (const [record,button] of buttons) button.setAttribute('aria-pressed',String(item===record));
      inspector.replaceChildren(p('Selected exhibit','eyebrow'),item?exhibit(item):p('No matching evidence.','lede'));
      animate(inspector,[{opacity:.45,transform:'translateX(9px)'},{opacity:1,transform:'none'}],210);
    };
    buttons=items.map(item=>{
      const key = item.scenario.category;
      const row = btn('',()=>pick(item));
      row.className = order.includes(key) ? `catalogue-record track-${key}` : 'catalogue-record';
      row.append(el('span','catalogue-number',catalogueNumbers.get(item)),el('span','catalogue-entry',
        el('span','catalogue-category',order.includes(key) ? key : 'Unknown category'),
        el('span','catalogue-meta',item.scenario.simulatedAt.slice(0,10),' · ',code(`${short(item.fingerprint)}…`))));
      return [item,row];
    });
    status.textContent = `${items.length} of ${data.evidence.length} records`;
    archive.replaceChildren(...buttons.map(([,button])=>button));
    pick(items[0]);
  };
  input.addEventListener('input', refresh); refresh();
  return el('div','',heading('04 / EVIDENCE LOCKER','The evidence index','Search dates, inputs, outcomes, and fingerprints. Select a catalogue entry to inspect the exhibit.'),
    el('div','tools',el('label','','Search evidence',input),categorySelect(lockerCategory,value=>{lockerCategory=value;refresh();})),status,el('div','locker-layout',archive,inspector));
}

function evidenceTable(items, expanded = false) {
  if (!items.length) return p('No matching reproduction records.', 'notice');
  return table(['Evidence / date', 'Category', 'Expected', 'Observed'], items.map(item => {
    const s = item.scenario;
    const detailed = el('details','',el('summary','',short(item.fingerprint)),el('pre','',JSON.stringify(s.input,null,2)),p(`Scenario ${s.id}`, 'meta'),p(`Fingerprint ${item.fingerprint}`, 'meta'));
    detailed.open = expanded;
    return [el('div','',detailed,code(s.simulatedAt),p(s.timeZone, 'meta')), category(s.category), code(format(item.expected)), el('span','warning',format(item.actual))];
  }));
}

function verificationBlock(interactive = false) {
  const v = data.verification, r = v?.report;
  if (!v) return p('No linked semantic verification report.', 'notice');
  const block = el('section','',el('h2','','Semantic verification'),stamp(r ? labelFor(r.verdict) : `Workflow ${v.status}`,r?.verdict === 'passed' ? 'good' : ''),
    p(`Run ${v.id} · ${v.policy}`,'meta'),r && p(`${r.passed} of ${r.planned} checks passed; ${r.failed} failed, ${r.unsupported} unsupported, ${r.notRun} unrun.`),
    table(['Evidence group','Evaluated checks'],[['Mandatory controls',v.coverage.controls],['Saved reproductions',`${v.coverage.replay} of ${v.replayAvailable} available`],
      ['Detection plan',v.coverage.detection],['Deterministic sweep',v.coverage.sweep],['Replay / detection overlap',`${v.coverage.overlap} shared scenario IDs`]]),
    p('Group totals count checks, not unique scenarios. No candidate JavaScript was executed and no patch was applied.','lede'));
  if (v.controls.length && interactive) {
    const output = el('div','panel'); output.setAttribute('aria-live','polite');
    const controls = el('div','tools');
    const select = i => {
      const point = v.controls[i];
      Array.from(controls.children).forEach((button,index) => button.setAttribute('aria-pressed',String(index === i)));
      output.replaceChildren(el('h3','',point.label),table(['Independent oracle','Original','Candidate'],[[format(point.expected),format(point.original),format(point.candidate)]]));
    };
    v.controls.forEach((point,i) => controls.append(btn(point.label,()=>select(i))));
    select(Math.max(0,v.controls.findIndex(point=>point.label==='Exact expiry')));
    block.append(el('h3','','Expiry boundary instrument'),p('Readout from stored verification controls; no candidate execution.','lede'),controls,output);
  }
  return block;
}
function sourceComparison(original, candidate) {
  if (original === null) return el('div','',p('Original unavailable: the current source does not match the saved proposal hash. The proposed source is shown without comparison.', 'notice'),
    el('pre','source-unmatched',candidate));
  const { rows, alignmentLimited } = alignSource(original,candidate);
  const line = (entry, mark) => entry === null ? null : el('div','source-line',
    el('span','source-line-number',`${mark} ${entry.number}`),el('code','',entry.text || ' '));
  const result = table(['Original source','Proposed source'],rows.map(row=>[
    el('div',row.changed && row.original ? 'removed' : '',line(row.original,row.changed ? '−' : '')),
    el('div',row.changed && row.candidate ? 'added' : '',line(row.candidate,row.changed ? '+' : ''))
  ]));
  result.classList.add('source-comparison');
  result.tabIndex = 0;
  result.setAttribute('role','region');
  result.setAttribute('aria-label','Original and proposed source comparison');
  return el('div','',alignmentLimited ? p('Large changed block: only the matching beginning and ending lines are aligned.','lede') : null,result);
}
function proposals(showCode) {
  return data.repair?.proposals.length ? data.repair.proposals.map(item=>el('section','case-panel forensic-proposal',p(category(item.category),'eyebrow'),el('h3','',item.target),
    stamp(item.category==='auth' && data.verification?.report ? labelFor(data.verification.report.verdict) : 'Proposed · Pending verification'),
    p(item.cause),p(item.explanation,'lede'),
    el('details','case-details',el('summary','','Proposal receipt'),p(`Proposal ${item.id} · Revision ${data.revision}`,'meta'),
      p(`Original SHA-256 ${item.originalHash} · Candidate SHA-256 ${item.candidateHash}`,'meta')),
    showCode ? el('details','case-details',el('summary','','Compare original and proposed source'),sourceComparison(item.original,item.replacement)) : null)) : p('No accepted proposal in the linked records.', 'notice');
}
function lab() {
  return el('div','',heading('05 / FORENSIC LABORATORY','Repairs under glass','Read the saved proposal and independent semantic checks. Matching lines are aligned; removals and additions are marked − and +. This is a read-only comparison, not an applicable patch.'),proposals(true),verificationBlock(true));
}
function recovery() {
  const events = [];
  for (const row of data.trail) {
    events.push([row.startedAt,`${row.kind} · job opened`,row.id]);
    if (row.checkpoint) events.push([row.checkpoint.time,`${row.kind} · latest retained checkpoint`,`${row.checkpoint.id} / ${row.checkpoint.phase}`]);
    if (row.endedAt) events.push([row.endedAt,`${row.kind} · ${row.status}`,row.id]);
  }
  events.sort((a,b)=>a[0].localeCompare(b[0]));
  return el('div','',data.trail.map(row=>el('section','panel',p(row.kind,'eyebrow'),el('h3','',row.status),p(row.id,'meta'),
    p(`${row.runs} workflow ${row.runs===1?'attempt':'attempts'}${row.kind==='repair'?'':` · ${row.batches} committed batches`}`),
    row.checkpoint ? p(`Completed: ${row.checkpoint.done.join(', ') || 'none'} · Next: ${row.checkpoint.next.join(', ') || 'none'}`,'meta') : p('No committed checkpoint.'),
    row.accounting.available ? p(`Supervisor reservations: ${row.accounting.attempts}/${row.accounting.limit}${row.accounting.uncertain?' · termination unconfirmed':''}.`) : p(row.accounting.message,'lede'))),
    el('ol','watch-list',events.map(([time,event,ref])=>el('li','',p(time,'mono'),el('strong','',event),p(ref,'meta')))),
    p('Only persisted timestamps and the latest retained checkpoint are shown. An event-by-event interruption or resumption log is not retained here.','lede'));
}
function repositoryQuality() {
  const sonar = data.qualityEvidence?.sonarQube;
  const heading = el('h2','','Repository quality evidence');
  const scope = p('SonarQube Cloud analyzes repository source only. It did not analyze an unapplied repair proposal; restricted candidate verification is reported separately.','lede');
  if (sonar?.status !== 'available') {
    const reason = { stale:'The imported analysis is older than 90 days.', mismatched:'The imported project or revision does not match.',
      malformed:'The imported evidence failed validation.' }[sonar?.status] ?? 'No SonarQube Cloud evidence was imported for this revision.';
    return el('section','',heading,scope,p(reason));
  }
  const analysis = sonar.evidence;
  const gate = { OK:'Passed', ERROR:'Failed', WARN:'Warning', NONE:'No gate computed' }[analysis.qualityGate];
  const metrics = { reliability_rating:'Reliability rating', security_rating:'Security rating', sqale_rating:'Maintainability rating',
    software_quality_reliability_rating:'Reliability rating (multi-quality)', software_quality_security_rating:'Security rating (multi-quality)',
    software_quality_maintainability_rating:'Maintainability rating (multi-quality)', coverage:'Coverage', duplicated_lines_density:'Duplicated lines' };
  const rows = Object.entries(metrics).filter(([key])=>Object.hasOwn(analysis.metrics,key)).map(([key,label])=>[label,
    key.endsWith('rating') ? `${analysis.metrics[key]} / 5 (1 is best)` : `${analysis.metrics[key]}%`]);
  return el('section','',heading,scope,p('Manual import · exact revision match · not independently authenticated','eyebrow'),
    p(`Reported quality gate: ${gate}`),p(`${analysis.organization} / ${analysis.projectKey} · ${analysis.analyzedAt}`,'meta'),
    p(`Revision ${analysis.revision} · Analysis ${analysis.analysisId}`,'meta'),p(analysis.referenceUrl,'meta'),
    rows.length ? table(['Reported metric','Value'],rows) : p('No metrics were supplied for this analysis.','lede'));
}
function nightWatchSection(watch) {
  const time = ms => `${Math.floor(ms/3600000)}h ${Math.floor(ms/60000)%60}m ${Math.floor(ms/1000)%60}s`;
  return el('section','',el('h2','','Night Watch investigation service'),
    p(`${watch.mode === 'rehearsal' ? 'Rehearsal · does not qualify' : 'Overnight schedule · qualification not asserted'} · ${watch.status}`,'eyebrow'),
    p(`${time(watch.elapsedMs)} wall time · ${time(watch.longestObservedSessionMs)} longest observed session · ${time(watch.durationsMs.active)} active · ${time(watch.durationsMs.waiting)} waiting · ${time(watch.durationsMs.unobserved)} unobserved`),
    p(`${watch.coverage.uniqueScenarios} distinct inputs · ${watch.coverage.uniqueReproductions} unique reproductions · ${watch.coverage.categories.length} defect categories.`),
    table(['Investigation','State','Campaign'],watch.investigations.map(task=>[task.id,[task.status,task.reason].filter(Boolean).join(' · '),task.campaignId ?? '—'])),
    watch.calendarMission ? p(`Local ${watch.calendarMission.model} · ${watch.calendarMission.status} · ${watch.calendarMission.reservations} local reservations · independent calendar oracle: ${watch.calendarMission.correction?.verdict ?? 'not verified'}. No correction applied.`) : null,
    p(`Recovery records: ${watch.recovery.length}. Provider reservations recorded: ${watch.provider.recordedReservations}/${watch.provider.budget}${watch.provider.accountingComplete ? '' : ' (accounting incomplete)'}.`),
    p(`Saved repository quality evidence: ${watch.qualityEvidence.sonarQube.status}${watch.qualityEvidence.sonarQube.status === 'available' ? ` · reported gate ${watch.qualityEvidence.sonarQube.evidence.qualityGate} · manual import` : ''}.`),
    p(`Restricted authentication verification: ${watch.verification?.report.verdict ?? 'not recorded'}.`),
    watch.repairs.length ? table(['Category','Proposal','Verification'],watch.repairs.map(row=>[row.category,row.proposalId ?? row.proposalStatus,row.verificationStatus])) : null,
    watch.recovery.length ? table(['Date (UTC)','Recovery event','Investigation'],watch.recovery.map(row=>[row.at,row.event,row.task ?? '—'])) : null,
    el('h3','','Human review'),el('ul','',watch.humanReview.map(note=>el('li','',note))));
}
function dossier(print = false) {
  const s = data.summary;
  return el('article','paper',p('CHRONOGUARD / THE MIDNIGHT BUREAU / MORNING DOSSIER','eyebrow'),el('h1','','The future leaves clues.'),
    p('Investigating tomorrow’s failures, tonight.'),p(`Detection ${data.selection.detection} · Revision ${data.revision}`,'meta'),
    p(`${data.range.from} — ${data.range.to} · Reference ${data.range.reference} · Seed ${data.seed}`,'meta'),
    el('section','',el('h2','','Executive summary'),p(s?`${s.totalScenarios} scenarios examined, ${s.passedScenarios} passed, ${s.failedScenarios} mismatched across ${activeCases().length} categories. ${s.executionErrors} execution errors; ${s.unsupportedScenarios} unsupported.`:'No completed detection totals available.'),
      table(['Case','Technical scope','Reproductions'],order.map(key=>[`CASE ${names[key][0]} / ${names[key][1]}`,category(key),rowsFor(key).length]))),
    el('section','',el('h2','','Proposed repairs'),proposals(false)),
    verificationBlock(),repositoryQuality(),data.nightWatch ? nightWatchSection(data.nightWatch) : null,el('section','',el('h2','','Recovery record'),recovery()),
    el('section','',el('h2','','Unresolved findings and limits'),data.notices.map(message=>p(message)),
      p('This report describes synthetic runs. Unsupported cases are not evidence of defects. No patch was applied or deployed. Restricted semantic verification is not execution in a sandbox or a proof for untested inputs.'),
      p('Reproduced categories without passing linked verification: '+(order.filter(key=>rowsFor(key).length && !(key==='auth' && data.verification?.report?.verdict==='passed')).map(category).join('; ') || 'none in this selection.'))),
    el('section','',el('h2','','Reproduction appendix'),evidenceTable(data.evidence, print)));
}
function render(focus = false) {
  if (!data) return;
  const [route, arg] = location.hash.slice(1).split('/');
  const page = sections.includes(route) ? route : 'headquarters';
  for (const anchor of document.querySelectorAll('nav a')) {
    if (anchor.hash === `#${page}`) anchor.setAttribute('aria-current','page'); else anchor.removeAttribute('aria-current');
  }
  const builders = { headquarters:overview, atlas, cases:()=>cases(arg), locker, lab,
    watch:()=>el('div','',heading('06 / NIGHT WATCH','The night watch ledger','Saved checkpoints and supervisor accounting for the selected headquarters evidence.'),
      data.nightWatch ? nightWatchSection(data.nightWatch) : p('No separate Night Watch service report is linked to this selection. The workflow checkpoint history below is not an overnight run.','lede'),recovery()),
    dossier:()=>{
      const download = el('a','action','Export report JSON'); download.href='/api/report.json'; download.download='chronoguard-dossier.json';
      return el('div','',el('div','tools',btn('Print / Save as PDF',()=>window.print()),download),dossier());
    } };
  stopInstrument?.(); stopInstrument=undefined;
  document.querySelector('#index').open=false;
  view.dataset.page=page;
  view.replaceChildren(builders[page]());
  view.querySelectorAll('.watch-list,.code-grid').forEach(node=>{node.dataset.reveal='';});
  reveal(view);
  if (page==='headquarters') activateHero(view);
  else animate(view.firstElementChild,[{transform:'translateY(10px)',opacity:.35},{transform:'none',opacity:1}],360);
  if (focus) { window.scrollTo(0,0); document.querySelector('#main').focus({preventScroll:true}); }
}
const index = document.querySelector('#index');
index.addEventListener('click',event=>{ if (event.target.closest('nav a')) index.open=false; });
document.addEventListener('keydown',event=>{ if(event.key==='Escape' && index.open) {index.open=false; index.querySelector('summary').focus();} });
window.addEventListener('hashchange',()=>{ if(location.hash!=='#main') render(true); });
archiveIntro();
window.addEventListener('beforeprint',()=>{ if (data) document.querySelector('#print').replaceChildren(dossier(true)); });
try {
  const response = await fetch('/api/report.json', { redirect:'error' });
  for (const link of document.querySelectorAll('[data-dashboard-extra]')) {
    link.hidden = response.headers.get(`X-Chronoguard-${link.dataset.dashboardExtra}`) !== 'available';
  }
  if (!response.ok) throw new Error('Snapshot unavailable');
  data = await response.json();
  notice.textContent = data.notices.join(' ');
  render();
} catch {
  notice.textContent = 'The selected detection snapshot could not be opened. Check the job ID and try again after any worker has closed the database.';
}
