const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const api = (u, opt) => fetch(u, opt).then(r => r.json());
const fmtBytes = b => b > 1e6 ? (b/1e6).toFixed(1)+' MB' : (b/1e3).toFixed(0)+' KB';
const p2 = n => String(n).padStart(2,'0');
const dmy = d => `${p2(d.getDate())}/${p2(d.getMonth()+1)}/${d.getFullYear()}`;            // Date -> dd/mm/yyyy (local)
const fmtTime = t => { if(!t) return '-'; const d=new Date(t*1000); return `${dmy(d)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
// "2026-11-10 11:41:07" (from server) -> "10/11/2026 11:41:07"
const fmtCall = s => { const m=/^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(s||''); return m ? `${m[3]}/${m[2]}/${m[1]}${m[4]}` : (s||'-'); };
// dd/mm/yyyy text -> yyyy-mm-dd for the API; '' if empty; null if invalid
function isoDate(str){
  str=(str||'').trim(); if(!str) return '';
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str); if(!m) return null;
  const d=+m[1], mo=+m[2], y=+m[3], dt=new Date(y,mo-1,d);
  if(dt.getFullYear()!==y||dt.getMonth()!==mo-1||dt.getDate()!==d) return null;
  return `${y}-${p2(mo)}-${p2(d)}`;
}
// read a date box; returns iso string, '' (empty) or null (invalid, already reported)
function readDate(id, required){
  const v=isoDate($(id).value);
  if(v===null || (required && v==='')){ alert('Ngày không hợp lệ. Nhập theo dạng dd/mm/yyyy, ví dụ 05/11/2026.'); $(id).focus(); return null; }
  return v;
}
// auto-insert slashes while typing digits
document.addEventListener('input', e=>{
  const el=e.target; if(!el.classList || !el.classList.contains('date')) return;
  if(e.inputType && e.inputType.startsWith('delete')) return;
  let v=el.value.replace(/[^\d]/g,'').slice(0,8);
  if(v.length>4) v=v.slice(0,2)+'/'+v.slice(2,4)+'/'+v.slice(4);
  else if(v.length>2) v=v.slice(0,2)+'/'+v.slice(2);
  el.value=v;
});
const esc = v => String(v??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtDur = s => { s=Math.round(s||0); return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`; };

// ---------------- current user / permissions
window._me = null;
const canManage = () => !!(window._me && (window._me.is_admin || window._me.can_manage));
const isAdmin = () => !!(window._me && window._me.is_admin);
async function loadMe(){
  const r = await fetch('/api/me');
  if(r.status === 401){ location.href = '/login'; return false; }
  window._me = await r.json();
  const nm = window._me.full_name || window._me.username || '';
  $('#me-name').textContent = nm; $('#m-user').textContent = nm;
  $('#me').textContent = window._me.is_admin ? 'Quản trị viên' : (window._me.can_manage ? 'Quản lý thiết bị' : 'Chỉ xem');
  $('#me-initial').textContent = (nm.trim()[0] || 'U').toUpperCase();
  $$('.admin-only').forEach(e => e.style.display = isAdmin() ? '' : 'none');
  $('#btn-add-device').style.display = canManage() ? '' : 'none';
  return true;
}

// tabs
$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x=>x.classList.remove('active'));
  $$('.tab-panel').forEach(x=>x.classList.remove('active'));
  t.classList.add('active');
  $('#tab-'+t.dataset.tab).classList.add('active');
  if(t.dataset.tab==='system'){ loadUsers(); loadSettings(); loadLogs(); }
  if(t.dataset.tab==='devices'){ loadDevices(); loadConnEvents(); }
  // recordings tab: do NOT auto-load — user must pick a filter and press Xem
});
function gotoTab(name){ const b=[...$$('.tab')].find(x=>x.dataset.tab===name); if(b) b.click(); }

// ---------------- devices
const ICON = {
  dl:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>',
  stop:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  phone:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/></svg>',
  edit:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  del:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
  play:'<svg viewBox="0 0 24 24" aria-hidden="true" style="fill:currentColor;stroke:none"><path d="M7 4v16l13-8z"/></svg>',
  alert:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>',
  back:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5"/></svg>',
  ok:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
};
function devStatus(d){
  if(d.busy) return ['busy','Đang tải', 'Đang thao tác — phiên vẫn được giữ'];
  if(d.online===true) return ['on','Online','Đang kết nối'];
  if(d.online===false) return ['off','Offline', 'Mất kết nối — tự thử lại chu kỳ sau' + (d.online_msg ? ': '+d.online_msg : '')];
  return d.enabled ? ['idle','Chưa kiểm tra','Đang chờ lần kiểm tra đầu tiên'] : ['idle','Tạm dừng','Auto Backup đang tắt'];
}
function renderDevices(){
  const devs = window._devices || [];
  const q = ($('#dev-search').value||'').trim().toLowerCase();
  const list = q ? devs.filter(d => (d.name||'').toLowerCase().includes(q) || (d.host||'').includes(q)) : devs;
  const el = $('#device-list');
  if(!devs.length){ el.innerHTML = '<tr><td colspan="6" class="empty">Chưa có thiết bị. Bấm Thêm thiết bị để bắt đầu.</td></tr>'; return; }
  if(!list.length){ el.innerHTML = '<tr><td colspan="6" class="empty">Không có thiết bị nào khớp “'+esc(q)+'”.</td></tr>'; return; }
  el.innerHTML = list.map(d=>{
    const [cls,label,tip] = devStatus(d);
    const n = devs.indexOf(d)+1;
    return `<tr>
      <td class="c-idx">${n}</td>
      <td class="c-name"><div class="dname">${esc(d.name)}</div><div class="dip">${esc(d.host)}:${d.port}</div></td>
      <td class="c-st"><span class="badge ${cls}" title="${esc(tip)}">${label}</span></td>
      <td class="c-auto">${d.enabled ? '<span class="auto-yes" title="Đang bật Auto Backup">✓</span><span class="sr">Bật</span>'
                                     : '<span class="auto-no" title="Auto Backup tắt">✕</span><span class="sr">Tắt</span>'}</td>
      <td class="c-last"><div class="num" style="font-size:12.5px">${fmtTime(d.last_run)}</div><div class="dsub" title="${esc(d.last_status||'')}">${esc(d.last_status||'Chưa chạy')}</div></td>
      <td class="c-act"><div class="acts">
        ${d.busy ? `<button class="icon-btn del" onclick="stopJob(${d.id})" aria-label="Dừng tải" title="Dừng tải">${ICON.stop}</button>`
                 : `<button class="icon-btn go" onclick="downloadNow(${d.id})" aria-label="Tải file" title="Tải file">${ICON.dl}</button>`}
        <button class="icon-btn" onclick="callLog(${d.id})" aria-label="Nhật ký cuộc gọi" title="Nhật ký cuộc gọi">${ICON.phone}</button>
        ${canManage() ? `<button class="icon-btn" onclick="editDevice(${d.id})" aria-label="Sửa" title="Sửa">${ICON.edit}</button>
        <button class="icon-btn del" onclick="delDevice(${d.id})" aria-label="Xóa" title="Xóa">${ICON.del}</button>` : ''}
      </div></td>
    </tr>`;
  }).join('');
}
async function loadDevices(){
  let devs; try{ devs = await api('/api/devices'); }catch(e){ return; }
  if(!Array.isArray(devs)) return;
  window._devices = devs;
  const filt = $('#rec-filter'), cur = filt.value;
  filt.innerHTML = '<option value="">Tất cả thiết bị</option>' + devs.map(d=>`<option value="${d.id}">${esc(d.name)}</option>`).join('');
  filt.value = cur;
  renderDevices();
  renderStats(devs);
}
$('#dev-search').addEventListener('input', renderDevices);
function renderStats(devs){
  const busy = devs.filter(d=>d.busy), off = devs.filter(d=>d.online===false);
  $('#st-total').textContent = devs.length;
  $('#st-total-h').textContent = devs.filter(d=>d.enabled).length + ' bật Auto Backup';
  $('#st-active').textContent = devs.filter(d=>d.busy || d.online===true).length;
  $('#st-dl').textContent = busy.length;
  $('#st-dl-h').textContent = busy.length ? busy.map(d=>d.name).join(', ') : 'Không có lệnh tải';
  $('#st-offline').textContent = off.length;
  $('#st-offline-h').textContent = off.length ? '' : 'Tất cả đều kết nối';
}
const fmtShort = t => { if(!t) return '—'; const d=new Date(t*1000); return `${p2(d.getDate())}/${p2(d.getMonth()+1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const fmtHM = t => { const d=new Date(t*1000); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
async function loadConnEvents(){
  let evs; try{ evs = await api('/api/conn-events'); }catch(e){ return; }
  const box = $('#conn-events'); if(!box || !Array.isArray(evs)) return;
  if(!evs.length){ box.innerHTML = `<div class="evt-empty">${ICON.ok}Tất cả thiết bị đang kết nối.</div>`; return; }
  box.innerHTML = evs.map(e=>{
    const up = !!e.up_ts;
    const st = up ? ('Khôi phục ' + fmtHM(e.up_ts) + (e.backfill ? ' · đã tải bù' : '')) : 'Đang mất kết nối';
    return `<div class="evt ${up?'up':'down'}">
      <div class="evt-ic">${up ? ICON.back : ICON.alert}</div>
      <div><div class="evt-n">${esc(e.name)}</div>
        <div class="evt-d">Mất ${fmtShort(e.down_ts)}</div>
        <div class="evt-s">${st}</div></div>
    </div>`;
  }).join('');
}
async function stopJob(id){
  if(!confirm('Dừng lệnh đang chạy của thiết bị này?')) return;
  const r = await api(`/api/devices/${id}/stop`,{method:'POST'});
  alert(r.msg||''); setTimeout(loadDevices, 1500);
}
let dlDevice = null;
function downloadNow(id){                 // open date-range popup
  dlDevice = id;
  const dev = (window._devices||[]).find(x=>x.id===id);
  $('#dl-title').textContent = 'Tải file ghi âm: ' + (dev?dev.name:('#'+id));
  const today = dmy(new Date());
  $('#dl-from').value = today; $('#dl-to').value = today;
  $('#dl-modal').classList.remove('hidden');
}
$('#dl-cancel').onclick = ()=>$('#dl-modal').classList.add('hidden');
$('#dl-go').onclick = async ()=>{
  const from=readDate('#dl-from',true); if(from===null) return;
  const to=readDate('#dl-to',true); if(to===null) return;
  $('#dl-modal').classList.add('hidden');
  const r = await api(`/api/devices/${dlDevice}/download`,
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from,to})});
  alert(r.msg||'Đã bắt đầu tải'); setTimeout(loadDevices, 1500);
};
async function delDevice(id){
  if(!confirm('Xóa thiết bị này? (file đã tải vẫn giữ)')) return;
  await api(`/api/devices/${id}`,{method:'DELETE'}); loadDevices();
}
const FIELDS=['name','host','port','user','interval_min','lookback_days'];
function openModal(d){
  d = d||{};
  $('#modal-title').textContent = d.id?'Sửa thiết bị':'Thêm thiết bị';
  $('#f-id').value = d.id || '';          // explicit: add = empty, edit = id (never leaks previous edit)
  FIELDS.forEach(k=>{ const e=$('#f-'+k); if(e) e.value = d[k]!==undefined && d[k]!==null ? d[k] : (e.defaultValue||''); });
  $('#f-password').value=''; $('#f-password').placeholder = d.id?'để trống = giữ nguyên':'nhập mật khẩu';
  $('#f-enabled').checked = d.enabled===undefined?true:!!d.enabled;
  setTest(null);
  $('#f-password').type='password'; $('#btn-eye').classList.remove('on');
  $('#modal').classList.remove('hidden');
  setTimeout(()=>$('#f-name').focus(), 30);
}
function editDevice(id){ openModal((window._devices||[]).find(x=>x.id===id)); }
$('#btn-add-device').onclick = ()=>openModal({});
$('#btn-cancel').onclick = $('#btn-x').onclick = ()=>$('#modal').classList.add('hidden');
$('#btn-eye').onclick = ()=>{ const p=$('#f-password'), on = p.type==='password';
  p.type = on ? 'text' : 'password'; $('#btn-eye').classList.toggle('on', on);
  $('#btn-eye').setAttribute('aria-label', on ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'); };
function setTest(state, msg){
  const b=$('#test-result');
  if(!state){ b.hidden=true; b.className='test-box'; b.textContent=''; return; }
  b.hidden=false; b.className='test-box' + (state==='ok'?' ok':state==='err'?' err':'');
  b.innerHTML = (state==='ok'?ICON.ok:state==='err'?ICON.alert:'') + '<span></span>';
  b.querySelector('span').textContent = msg;
}
function formData(){
  const d={}; ['name','host','port','user','interval_min','lookback_days'].forEach(k=>d[k]=$('#f-'+k).value);
  const pw=$('#f-password').value; if(pw) d.password=pw;          // blank = keep current
  d.method='db6066'; d.db_folder='';                             // standalone only
  d.enabled = $('#f-enabled').checked?1:0; return d;
}
$('#btn-save').onclick = async ()=>{
  const d=formData(); const id=$('#f-id').value;
  if(id) await api(`/api/devices/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
  else   await api('/api/devices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
  $('#modal').classList.add('hidden'); loadDevices();
};
$('#btn-test').onclick = async ()=>{
  const d=formData();                       // test the values in the form, even before saving
  if(!d.host){ setTest('err','Nhập IP thiết bị trước.'); $('#f-host').focus(); return; }
  const id=$('#f-id').value; if(id) d.id=+id;   // editing: blank password = dùng mật khẩu đã lưu
  const btn=$('#btn-test'); btn.disabled=true;
  setTest('wait','Đang kiểm tra kết nối...');
  try{
    const r = await api('/api/devices/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
    setTest(r.ok?'ok':'err', (r.ok?'Kết nối được. ':'Không kết nối được: ')+(r.msg||''));
  } catch(e){ setTest('err','Lỗi: '+e); } finally { btn.disabled=false; }
};

// ---------------- recordings (call log) — nothing loads until user presses "Xem"
let recPage = 1, recLoaded = false;
async function loadRecordings(){
  const did = $('#rec-filter').value;
  const ps = $('#rec-pagesize').value;
  const from=readDate('#rec-from',false); if(from===null) return;
  const to=readDate('#rec-to',false); if(to===null) return;
  const qs = new URLSearchParams({page: recPage, page_size: ps});
  if(did) qs.set('device', did);
  if(from) qs.set('from', from);
  if(to) qs.set('to', to);
  const r = await api('/api/recordings?'+qs.toString());
  recLoaded = true;
  $('#rec-count').textContent = `${r.total} file`;
  const tb = $('#rec-table tbody'); tb.innerHTML='';
  if(!r.items.length){
    $('#rec-table').style.display='none'; $('#pager').style.display='none';
    $('#rec-empty').style.display='block';
    $('#rec-empty').textContent = 'Không có file nào khớp bộ lọc.';
    return;
  }
  $('#rec-empty').style.display='none';
  window._recItems = r.items;
  tb.innerHTML = r.items.map((x,i)=>{
    const dir = x.direction==='Gọi đi' ? '<span class="dir-out">Gọi đi</span>'
              : x.direction==='Gọi đến' ? '<span class="dir-in">Gọi đến</span>' : esc(x.direction||'');
    return `<tr data-rid="${x.id}" class="${x.id===curRid?'playing':''}">
      <td class="c-left num">${fmtCall(x.call_time)}</td><td>${dir}</td><td class="num">${esc(x.phone||'-')}</td><td>${esc(x.channel||'-')}</td>
      <td>${esc(x.device_name)}</td><td class="num">${fmtDur(x.duration)}</td><td class="num sub">${fmtBytes(x.bytes)}</td>
      <td><div class="acts"><button class="icon-btn go" onclick="recPlay(${i})" aria-label="Nghe" title="Nghe">${ICON.play}</button>
        <a class="icon-btn" href="/api/recordings/${x.id}/download" aria-label="Tải xuống" title="Tải xuống">${ICON.dl}</a></div></td>
    </tr>`;
  }).join('');
  $('#rec-table').style.display='';
  $('#pager').style.display = r.pages>1 ? 'flex' : 'none';
  $('#pg-info').textContent = `Trang ${r.page}/${r.pages}`;
  $('#pg-prev').disabled = r.page<=1;
  $('#pg-next').disabled = r.page>=r.pages;
}
function recPlay(i){
  const x=(window._recItems||[])[i]; if(!x) return;
  const dir = x.direction ? x.direction+' ' : '';
  play(x.id, `${dir}${x.phone||''} · ${x.device_name||''}${x.channel ? ' · '+x.channel : ''}`);
}
// ---- player with waveform (peaks decoded in the browser from the served WAV)
let curRid = null, waveBars = [];
const BARS = 120;
const pl = $('#player');
function drawWave(peaks){
  const w = $('#pl-wave');
  w.innerHTML = peaks.map(p=>`<i style="height:${Math.max(3, Math.round(p*34))}px"></i>`).join('');
  waveBars = [...w.children];
}
function flatWave(){ drawWave(Array.from({length:BARS},(_,i)=>0.18+0.12*Math.abs(Math.sin(i*0.5)))); }
async function play(id,title){
  curRid = id;
  $$('#rec-table tbody tr').forEach(tr=>tr.classList.toggle('playing', +tr.dataset.rid===id));
  $('#player-wrap').style.display='flex';
  $('#player-title').textContent = title||'';
  $('#pl-time').textContent = '00:00 / 00:00';
  flatWave();
  try{
    const buf = await (await fetch('/api/recordings/'+id+'/play')).arrayBuffer();
    if(curRid!==id) return;
    pl.src = URL.createObjectURL(new Blob([buf],{type:'audio/wav'}));
    pl.play().catch(()=>{});
    const AC = window.AudioContext || window.webkitAudioContext;
    if(AC){
      const ac = new AC(); const ab = await ac.decodeAudioData(buf.slice(0)); ac.close && ac.close();
      const ch = ab.getChannelData(0), step = Math.max(1, Math.floor(ch.length/BARS)); let peaks=[], mx=0;
      for(let b=0;b<BARS;b++){ let m=0; for(let k=b*step;k<Math.min(ch.length,(b+1)*step);k+=8){ const v=Math.abs(ch[k]); if(v>m) m=v; } peaks.push(m); if(m>mx) mx=m; }
      if(curRid===id && mx>0) drawWave(peaks.map(v=>v/mx));
    }
  }catch(e){ /* keep flat waveform; audio element may still play */ }
  $('#player-wrap').scrollIntoView({behavior:'smooth',block:'nearest'});
}
pl.addEventListener('timeupdate', ()=>{
  const d = pl.duration || 0, t = pl.currentTime || 0, f = d ? t/d : 0;
  $('#pl-time').textContent = `${fmtDur(t)} / ${fmtDur(d)}`;
  const cut = Math.floor(f*waveBars.length);
  waveBars.forEach((b,i)=>b.classList.toggle('past', i<cut));
  $('#pl-wave').setAttribute('aria-valuenow', Math.round(f*100));
});
pl.addEventListener('play', ()=>$('#player-wrap').classList.add('is-playing'));
pl.addEventListener('pause', ()=>$('#player-wrap').classList.remove('is-playing'));
pl.addEventListener('ended', ()=>$('#player-wrap').classList.remove('is-playing'));
$('#pl-toggle').onclick = ()=>{ if(!pl.src) return; pl.paused ? pl.play() : pl.pause(); };
$('#pl-wave').addEventListener('click', e=>{
  if(!pl.duration) return; const r=e.currentTarget.getBoundingClientRect();
  pl.currentTime = Math.max(0, Math.min(1,(e.clientX-r.left)/r.width)) * pl.duration;
});
$('#pl-wave').addEventListener('keydown', e=>{
  if(!pl.duration) return;
  if(e.key==='ArrowRight'){ pl.currentTime=Math.min(pl.duration, pl.currentTime+5); e.preventDefault(); }
  if(e.key==='ArrowLeft'){ pl.currentTime=Math.max(0, pl.currentTime-5); e.preventDefault(); }
  if(e.key===' '){ pl.paused?pl.play():pl.pause(); e.preventDefault(); }
});
function applyFilter(){ recPage=1; loadRecordings(); }
$('#btn-apply-filter').onclick = applyFilter;
$('#rec-pagesize').onchange = ()=>{ if(recLoaded) applyFilter(); };
$('#pg-prev').onclick = ()=>{ if(recPage>1){recPage--; loadRecordings();} };
$('#pg-next').onclick = ()=>{ recPage++; loadRecordings(); };
// ---------------- live call-log popup (fetch CDR directly from device)
let clDevice = null;
function callLog(did){
  clDevice = (window._devices||[]).find(x=>x.id===did);
  $('#cl-title').textContent = 'Nhật ký cuộc gọi: ' + (clDevice?clDevice.name:('#'+did));
  const today = dmy(new Date());
  const wk = dmy(new Date(Date.now()-6*864e5));
  $('#cl-from').value = wk; $('#cl-to').value = today;
  $('#cl-status').textContent='';
  $('#cl-player-wrap').style.display='none';
  $('#cl-body').innerHTML = '<div class="empty">Chọn khoảng ngày rồi bấm Lấy nhật ký.</div>';
  $('#cl-modal').classList.remove('hidden');
}
$('#cl-close').onclick = $('#cl-x').onclick = ()=>{ $('#cl-player').pause(); $('#cl-modal').classList.add('hidden'); };
$('#cl-load').onclick = async ()=>{
  if(!clDevice) return;
  const from=readDate('#cl-from',true); if(from===null) return;
  const to=readDate('#cl-to',true); if(to===null) return;
  $('#cl-status').textContent='Đang lấy từ thiết bị...';
  $('#cl-load').disabled=true;
  try{
    const r = await api(`/api/devices/${clDevice.id}/calllog`,
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from,to})});
    if(r.error){ $('#cl-status').textContent='Lỗi: '+r.error; $('#cl-body').innerHTML=''; return; }
    $('#cl-status').textContent = `${r.total} cuộc gọi`;
    renderCallLog(r.items);
  } finally { $('#cl-load').disabled=false; }
};
function renderCallLog(items){
  if(!items.length){ $('#cl-body').innerHTML='<div class="empty">Không có cuộc gọi trong khoảng này.</div>'; return; }
  let h = `<table><thead><tr><th class="c-left">Thời điểm</th><th>Hướng</th><th>Số ĐT</th><th>Kênh</th><th>Thời lượng</th><th>Dung lượng</th><th></th></tr></thead><tbody>`;
  items.forEach((x,i)=>{
    const dir = x.direction==='Gọi đi' ? '<span class="dir-out">Gọi đi</span>'
              : x.direction==='Gọi đến' ? '<span class="dir-in">Gọi đến</span>' : esc(x.direction||'');
    let act;
    if(x.downloaded) act = `<button class="link" onclick="clPlayIdx(${i})">Nghe</button>`;
    else if(x.downloadable) act = `<button id="clbtn${i}" class="link" onclick="clFetch(${i})">Tải về</button>`;
    else act = '<span class="muted">Không có file</span>';
    h += `<tr><td class="c-left num">${fmtCall(x.call_time)}</td><td>${dir}</td><td class="num">${esc(x.phone||'-')}</td><td>${esc(x.channel||'-')}</td>
      <td class="num">${fmtDur(x.rec_time)}</td><td class="num">${fmtBytes(x.filesize)}</td><td>${act}</td></tr>`;
  });
  h += '</tbody></table>';
  $('#cl-body').innerHTML = h;
  window._clItems = items;
}
async function clFetch(i){
  const x = window._clItems[i];
  const btn = $('#clbtn'+i);
  btn.disabled=true; btn.textContent='Đang tải...';
  try{
    const r = await api(`/api/devices/${clDevice.id}/fetch`,
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({cdr:x.cdr})});
    if(!r.ok){ btn.disabled=false; btn.textContent='Tải về'; alert('Lỗi tải: '+(r.error||'')); return; }
    x.downloaded=true; x.rec_id=r.rec_id;
    btn.outerHTML = `<button class="link" onclick="clPlayIdx(${i})">Nghe</button>`;
    if($('#cl-autoplay').checked) clPlay(r.rec_id,(x.phone||'')+' · '+fmtCall(x.call_time));
  } catch(e){ btn.disabled=false; btn.textContent='Tải về'; alert('Lỗi: '+e); }
}
function clPlayIdx(i){
  const x=(window._clItems||[])[i]; if(!x||!x.rec_id) return;
  clPlay(x.rec_id, (x.phone||'')+' · '+fmtCall(x.call_time));
}
function clPlay(rid,title){
  $('#cl-player-wrap').style.display='block';
  $('#cl-player-title').textContent = title||'';
  const p=$('#cl-player'); p.src='/api/recordings/'+rid+'/play'; p.play();
  $('#cl-player-wrap').scrollIntoView({behavior:'smooth',block:'nearest'});
}

// ---------------- logs + update (auto-refresh in realtime)
let _logPrev = '';
async function loadLogs(){
  try{
    const l = await api('/api/logs');
    const box = $('#log-box');
    const text = l.join('\n');
    if(text === _logPrev) return;                 // no change -> no repaint
    _logPrev = text;
    // keep pinned to bottom only if the user is already near the bottom
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.textContent = text;
    if(atBottom) box.scrollTop = box.scrollHeight;
  }catch(e){}
}
$('#btn-refresh-log').onclick = loadLogs;
// poll every 2s while the System tab (holds the log) is visible
setInterval(()=>{ if($('#tab-system').classList.contains('active')) loadLogs(); }, 2000);
$('#btn-update').onclick = async ()=>{
  if(!confirm('Cập nhật từ GitHub và khởi động lại?')) return;
  const r = await api('/api/update',{method:'POST'});
  alert((r.ok?'Đã cập nhật, đang khởi động lại...\n\n':'Lỗi:\n')+(r.output||''));
};

// ---------------- retention settings (admin)
async function loadTls(){
  try{
    const t = await api('/api/tls');
    $('#tls-state').innerHTML = t.https
      ? '<span class="t-ok" style="font-weight:600">Đang bật HTTPS.</span>' + (t.custom ? ' Dùng chứng chỉ riêng của bạn.' : ' Chứng chỉ do CA nội bộ ArtechCMS cấp.')
      : '<span class="t-danger" style="font-weight:600">HTTPS đang tắt</span> — xem nhật ký hệ thống để biết lý do.';
    $('#tls-ca').style.display = t.ca ? '' : 'none';
    $('#tls-names').textContent = 'Chứng chỉ có hiệu lực cho: ' + [...t.names, ...t.ips].join(', ');
  }catch(e){}
}
async function loadSettings(){
  if(!isAdmin()) return;
  loadTls();
  const s = await api('/api/settings');
  $('#s-retention').value = s.retention_days;
  $('#last-cleanup').textContent = s.last_cleanup ? ('Lần dọn gần nhất: ' + fmtTime(s.last_cleanup)) : 'Chưa dọn lần nào.';
}
$('#btn-save-retention').onclick = async ()=>{
  const n = parseInt($('#s-retention').value||'0',10);
  const r = await api('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({retention_days:n})});
  $('#retention-msg').textContent = r.error ? r.error : (n>0 ? `Đã lưu: giữ ${n} ngày.` : 'Đã lưu: giữ vĩnh viễn.');
  $('#retention-msg').style.color = r.error ? 'var(--danger)' : 'var(--ok)';
};
$('#btn-cleanup-now').onclick = async ()=>{
  if(!confirm('Dọn file quá hạn ngay bây giờ?')) return;
  $('#retention-msg').textContent = 'Đang dọn...'; $('#retention-msg').style.color='var(--muted)';
  const r = await api('/api/cleanup',{method:'POST'});
  $('#retention-msg').textContent = r.msg||'Xong.'; $('#retention-msg').style.color='var(--ok)';
  loadSettings();
};

// ---------------- user management (admin)
async function loadUsers(){
  if(!isAdmin()) return;
  const users = await api('/api/users');
  if(!Array.isArray(users)) return;
  const devs = window._devices || [];
  const dname = id => (devs.find(d=>d.id===id)||{}).name || ('#'+id);
  const tb = $('#user-list'); tb.innerHTML='';
  users.forEach(u=>{
    const role = u.is_admin ? 'Quản trị viên' : (u.can_manage ? 'Thêm/sửa thiết bị' : 'Chỉ xem');
    const scope = u.is_admin || u.all_devices ? 'Tất cả'
                : (u.device_ids.length ? u.device_ids.map(dname).map(esc).join(', ') : 'Chưa gán');
    tb.innerHTML += `<tr>
      <td class="c-left"><div class="dname">${esc(u.username)}</div><div class="sub">${esc(u.full_name||'')}</div></td>
      <td><span class="role ${u.is_admin?'admin':''}">${role}</span></td><td class="sub">${scope}</td>
      <td><div class="acts">
        <button class="icon-btn" onclick="editUser(${u.id})" aria-label="Sửa" title="Sửa">${ICON.edit}</button>
        ${u.id===window._me.id ? '' : `<button class="icon-btn del" onclick="delUser(${u.id})" aria-label="Xóa" title="Xóa">${ICON.del}</button>`}
      </div></td></tr>`;
  });
}
function applyUserPerms(){
  $('#u-perms').style.display = $('#u-admin').checked ? 'none' : '';
  $('#u-devwrap').style.display = $('#u-all').checked ? 'none' : '';
}
function openUser(u){
  u = u||{};
  $('#user-modal-title').textContent = u.id ? 'Sửa người dùng' : 'Thêm người dùng';
  $('#u-id').value = u.id||''; $('#u-username').value = u.username||'';
  $('#u-fullname').value = u.full_name||''; $('#u-password').value='';
  $('#u-password').placeholder = u.id ? 'để trống = giữ nguyên' : 'nhập mật khẩu';
  $('#u-admin').checked = !!u.is_admin; $('#u-manage').checked = !!u.can_manage; $('#u-all').checked = !!u.all_devices;
  const chosen = new Set(u.device_ids||[]);
  $('#u-devices').innerHTML = (window._devices||[]).map(d =>
    `<label class="chk"><input type="checkbox" value="${d.id}" ${chosen.has(d.id)?'checked':''}> ${esc(d.name)}</label>`
  ).join('') || '<span class="sub">Chưa có thiết bị nào.</span>';
  $('#u-msg').textContent=''; applyUserPerms();
  $('#user-modal').classList.remove('hidden');
}
function editUser(id){ api('/api/users').then(us=>openUser(us.find(x=>x.id===id))); }
async function delUser(id){
  if(!confirm('Xóa người dùng này?')) return;
  const r = await api(`/api/users/${id}`,{method:'DELETE'});
  if(r.error) alert(r.error); loadUsers();
}
$('#btn-add-user').onclick = ()=>openUser({});
$('#u-cancel').onclick = ()=>$('#user-modal').classList.add('hidden');
$('#u-admin').onchange = applyUserPerms; $('#u-all').onchange = applyUserPerms;
$('#u-save').onclick = async ()=>{
  const id = $('#u-id').value;
  const body = {
    username: $('#u-username').value.trim(), full_name: $('#u-fullname').value.trim(),
    is_admin: $('#u-admin').checked, can_manage: $('#u-manage').checked, all_devices: $('#u-all').checked,
    device_ids: $$('#u-devices input:checked').map(e=>+e.value),
  };
  const pw = $('#u-password').value; if(pw) body.password = pw;
  if(!id && !pw){ $('#u-msg').textContent='Nhập mật khẩu.'; return; }
  if(!body.username){ $('#u-msg').textContent='Nhập tài khoản.'; return; }
  const r = id ? await api(`/api/users/${id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
               : await api('/api/users',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(r.error){ $('#u-msg').textContent=r.error; return; }
  $('#user-modal').classList.add('hidden'); loadUsers();
};
function openPw(){
  ['#pw-old','#pw-new','#pw-new2'].forEach(k=>$(k).value='');
  $('#pw-msg').textContent=''; $('#pw-who').textContent = 'Tài khoản: ' + ((window._me||{}).username||'');
  $('#pw-modal').classList.remove('hidden'); setTimeout(()=>$('#pw-old').focus(),30);
}
$('#btn-my-pw').onclick = $('#m-pw').onclick = openPw;
$('#pw-cancel').onclick = $('#pw-x').onclick = ()=>$('#pw-modal').classList.add('hidden');
$('#btn-change-pw').onclick = async ()=>{
  const old=$('#pw-old').value, nw=$('#pw-new').value;
  if(!old||!nw){ $('#pw-msg').textContent='Nhập mật khẩu hiện tại và mật khẩu mới.'; $('#pw-msg').style.color='var(--danger)'; return; }
  if(nw!==$('#pw-new2').value){ $('#pw-msg').textContent='Hai lần nhập mật khẩu mới không khớp.'; $('#pw-msg').style.color='var(--danger)'; return; }
  const r = await api('/api/me/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({old,new:nw})});
  $('#pw-msg').textContent = r.ok ? 'Đã đổi mật khẩu.' : (r.error||'Lỗi');
  $('#pw-msg').style.color = r.ok ? 'var(--ok)' : 'var(--danger)';
  if(r.ok){ ['#pw-old','#pw-new','#pw-new2'].forEach(k=>$(k).value=''); setTimeout(()=>$('#pw-modal').classList.add('hidden'), 1200); }
};

// ---------------- boot
(async ()=>{
  if(!await loadMe()) return;
  loadDevices();
  loadConnEvents();
  // devices tab: refresh every 5s (3s while a download is running so progress stays current)
  let tick = 0;
  setInterval(()=>{
    tick++;
    if(!$('#tab-devices').classList.contains('active')) return;
    const busy = (window._devices||[]).some(d=>d.busy);
    if((busy && tick % 3 === 0) || tick % 5 === 0){ loadDevices(); loadConnEvents(); }
  }, 1000);
})();

// Esc closes the top-most open modal
document.addEventListener('keydown', e=>{
  if(e.key!=='Escape') return;
  const open = $$('.modal:not(.hidden)'); const m = open[open.length-1]; if(!m) return;
  if(m.id==='cl-modal') $('#cl-player').pause();
  m.classList.add('hidden');
});
