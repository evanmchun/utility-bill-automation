(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const num = text => parseFloat(text.replace(/,/g, ''));
  const fmt = n => n.toLocaleString('en-US', {maximumFractionDigits: 3});
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const main = $('main'); main.id = 'report';
  document.body.insertAdjacentHTML('afterbegin','<a class="skip-link" href="#report">Skip to report</a>');
  const properties = all('.property').map((el,index) => {
    const name = $('.property-name strong',el).textContent;
    const account = $('.property-name > span',el).textContent.trim();
    const totalText = $('.summary-value strong',el).textContent;
    const readings = all('.reading-detail:not(.hourly-detail) tbody tr',el).map(tr=>({date:tr.cells[0].textContent.trim(),value:num(tr.cells[1].textContent)}));
    return {el,index,name,account,readings,total:num(totalText),unit:totalText.replace(/[\d.,\s]/g,''),review:!!$('.attention',el),search:(name+' '+account).toLowerCase()};
  });
  if (!properties.length) return;
  const unit = properties.find(p=>Number.isFinite(p.total))?.unit || '';
  all('.portfolio-stats strong').forEach(el=>el.textContent=el.textContent.replace(/\d+(?:\.\d+)?/g,n=>fmt(Number(n))));
  properties.forEach(p=>{
    const name=$('.property-name strong',p.el), parts=p.name.split(','); name.textContent=parts.shift();
    if(parts.length) name.insertAdjacentHTML('afterend',`<span class="locality">${esc(parts.join(',').trim())}</span>`);
    all('.summary-value strong',p.el).forEach(el=>{const n=num(el.textContent);if(Number.isFinite(n))el.textContent=`${fmt(n)} ${p.unit==='Gallons'?'gal':p.unit}`;});
    const badge=$('.attention',p.el);if(badge)badge.textContent='Needs review';
    all('th',p.el).forEach(th=>th.scope='col');
    $('table',p.el)?.setAttribute('aria-label',`Daily readings for ${p.name}`);
    const hours=$('.hour-chart',p.el);if(hours){hours.tabIndex=0;hours.setAttribute('role','region');hours.setAttribute('aria-label',`Hourly readings for ${p.name}`);}
    all('.hour-row',p.el).forEach(row=>{if(num($('.bar-value',row).textContent)===0)$('.bar-fill',row).style.width='0%';});
    $('.chart-large',p.el)?.insertAdjacentHTML('afterbegin','<h3>Daily water usage</h3>');
  });
  const totals=new Map();
  properties.forEach(p=>p.readings.forEach(r=>{if(Number.isFinite(r.value)){const v=totals.get(r.date)||{value:0,count:0,properties:new Set()};v.value+=r.value;v.properties.add(p.index);v.count=v.properties.size;totals.set(r.date,v);}}));
  const dates=[...totals.keys()].sort((a,b)=>new Date(a)-new Date(b));
  const max=Math.max(1,...[...totals.values()].map(r=>r.value));
  const points=dates.map((date,i)=>({date,x:55+i*565/Math.max(1,dates.length-1),y:160-totals.get(date).value/max*124}));
  const line=points.map(p=>`${p.x},${p.y}`).join(' ');
  const complete=[...totals.values()].every(r=>r.count===properties.length);
  const chart=dates.length?`<svg class="overview-chart" viewBox="0 0 650 198" role="img" aria-label="Combined daily water usage in ${esc(unit)}. Exact values are available in property daily readings.">
    ${[0,.5,1].map(f=>`<line x1="55" x2="620" y1="${160-f*124}" y2="${160-f*124}" stroke="#e3eae4"/><text x="46" y="${164-f*124}" text-anchor="end" font-size="10" fill="#607571">${fmt(Math.round(max*f))}</text>`).join('')}
    <polygon points="${points[0].x},160 ${line} ${points.at(-1).x},160" fill="#e3f0e7"/>
    <polyline points="${line}" fill="none" stroke="#217366" stroke-width="2.5" stroke-linejoin="round"/>
    ${points.map(p=>`<circle cx="${p.x}" cy="${p.y}" r="4" fill="#217366"><title>${esc(p.date)}: ${fmt(totals.get(p.date).value)} ${esc(unit)} (${totals.get(p.date).count} properties)</title></circle>`).join('')}
    <text x="55" y="187" font-size="11" fill="#607571">${esc(dates[0])}</text><text x="620" y="187" text-anchor="end" font-size="11" fill="#607571">${esc(dates.at(-1))}</text></svg>`:'<p>No daily readings available.</p>';
  const ranked=[...properties].filter(p=>Number.isFinite(p.total)).sort((a,b)=>b.total-a.total), sum=ranked.reduce((s,p)=>s+p.total,0);
  $('.portfolio-stats').insertAdjacentHTML('afterend',`<section class="overview" aria-label="Portfolio overview"><div class="overview-panel"><p class="eyebrow">Portfolio overview</p><h2>Water usage over time</h2><p class="subtle">Combined daily usage · ${esc(unit)}${complete?'':' · Some dates have incomplete property coverage'}</p>${chart}</div><div class="overview-panel"><p class="eyebrow">Usage distribution</p><h2>Where the water goes</h2><p class="subtle">Share of total reported usage</p>${ranked.map(p=>`<div class="rank-row"><a href="#${p.el.id}">${esc(p.name.split(',')[0])}</a><span>${sum?(p.total/sum*100).toFixed(1):'0'}%</span><div class="bar-track"><div class="bar-fill" style="width:${sum?p.total/sum*100:0}%"></div></div></div>`).join('')}</div></section>
    <div class="section-heading"><div><p class="eyebrow">Property details</p><h2>Your water usage, at a glance</h2></div><div class="actions"><button type="button" id="export" class="primary">Export daily CSV</button><button type="button" id="print">Print report</button></div></div>
    <div class="toolbar"><label class="search-field">Search properties<input id="search" type="search" placeholder="Address, account or meter" autocomplete="off"></label><label>Status<select id="status"><option value="all">All properties</option><option value="review">Needs review</option><option value="normal">No major alert</option></select></label><label>Sort by<select id="sort"><option value="original">Original order</option><option value="high">Highest usage</option><option value="low">Lowest usage</option><option value="name">Address A–Z</option></select></label><button type="button" id="expand">Expand all</button><button type="button" id="reset">Reset</button></div><p class="results" role="status" aria-live="polite" id="results"></p><div class="empty-state" hidden><h3>No matching properties</h3><p>Try another address or reset the filters.</p></div>`);
  $('.portfolio-hint').textContent='Select a property to view readings and review notes. Mini-charts use independent scales. Trends compare the second half of available readings with the first half.';
  main.insertAdjacentHTML('beforeend','<footer class="report-footer">Review flags identify usage spikes, zero readings or missing data; they do not confirm a leak. Totals cover available readings and may span different dates by property. Multiple readings on the same date are summed as reported. Sums of rounded daily readings may differ slightly from reported totals. This is a saved report, not a live feed.</footer>');
  const visible=()=>properties.filter(p=>!p.el.hidden);
  function syncExpand(){$('#expand').textContent=visible().length&&visible().every(p=>p.el.open)?'Collapse all':'Expand all';}
  function update(){
    const q=$('#search').value.trim().toLowerCase(),status=$('#status').value,sort=$('#sort').value;
    properties.forEach(p=>p.el.hidden=!p.search.includes(q)||(status==='review'&&!p.review)||(status==='normal'&&p.review));
    [...properties].sort((a,b)=>{if(sort==='name')return a.name.localeCompare(b.name);if(sort==='original')return a.index-b.index;if(!Number.isFinite(a.total)&&!Number.isFinite(b.total))return a.index-b.index;if(!Number.isFinite(a.total))return 1;if(!Number.isFinite(b.total))return -1;return sort==='high'?b.total-a.total:a.total-b.total;}).forEach(p=>$('.portfolio').append(p.el));
    const count=visible().length;$('#results').textContent=`Showing ${count} of ${properties.length} properties · Overview always includes all properties`;
    $('.empty-state').hidden=count>0;$('#export').disabled=count===0;$('#expand').disabled=count===0;syncExpand();
  }
  $('#search').addEventListener('input',update);$('#status').addEventListener('change',update);$('#sort').addEventListener('change',update);
  $('#reset').addEventListener('click',()=>{$('#search').value='';$('#status').value='all';$('#sort').value='original';update();});
  $('#expand').addEventListener('click',()=>{const open=!visible().every(p=>p.el.open);visible().forEach(p=>p.el.open=open);syncExpand();});
  properties.forEach(p=>p.el.addEventListener('toggle',syncExpand));
  all('.rank-row a').forEach(a=>a.addEventListener('click',()=>{$('#reset').click();const el=$(a.getAttribute('href'));el.open=true;$('summary',el).focus();}));
  $('#export').addEventListener('click',()=>{
    const quote=v=>'"'+String(v).replace(/^[=+@-]/,"'$&").replace(/"/g,'""')+'"';
    const rows=[['Property','Account / Meter','Date',`Usage (${unit})`]];
    visible().forEach(p=>p.readings.forEach(r=>rows.push([p.name,p.account,r.date,Number.isFinite(r.value)?r.value:''])));
    const url=URL.createObjectURL(new Blob(['\ufeff'+rows.map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='water-usage-daily.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  let printState;
  window.addEventListener('beforeprint',()=>{printState=all('details').map(el=>[el,el.open]);visible().forEach(p=>all('details',p.el).concat(p.el).forEach(el=>el.open=true));});
  window.addEventListener('afterprint',()=>{printState?.forEach(([el,open])=>el.open=open);});
  $('#print').addEventListener('click',()=>window.print());update();
})();
