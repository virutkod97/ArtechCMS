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
  $('#me').textContent = (window._me.full_name || window._me.username) + (window._me.is_admin ? ' · Quản trị' : '');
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
  // recordings tab: do NOT auto-load — user must pick a filter and press Xem
});
function gotoTab(name){ const b=[...$$('.tab')].find(x=>x.dataset.tab===name); if(b) b.click(); }

// ---------------- devices
async function loadDevices(){
  const devs = await api('/api/devices');
  const el = $('#device-list'); el.innerHTML='';
  const filt = $('#rec-filter'); filt.innerHTML='<option value="">Tất cả thiết bị</option>';
  if(!devs.length) el.innerHTML = '<tr><td colspan="5" class="empty">Chưa có thiết bị. Bấm Thêm thiết bị để bắt đầu.</td></tr>';
  devs.forEach((d,i)=>{
    filt.innerHTML += `<option value="${d.id}">${esc(d.name)}</option>`;
    const auto = d.enabled ? '<span class="chk-yes" title="Tự động sao lưu">✓</span>'
                           : '<span class="chk-no" title="Không tự động">✕</span>';
    const odot = d.busy ? 'busy' : d.online===true ? 'up' : d.online===false ? 'down' : 'unknown';
    const otitle = d.busy ? 'Đang thao tác (tải/nghe) — phiên vẫn được giữ'
                 : d.online===true ? 'Online — đang giữ phiên'
                 : d.online===false ? ('Mất kết nối — sẽ kiểm tra lại chu kỳ sau'+(d.online_msg?': '+d.online_msg:''))
                 : 'Chưa kiểm tra';
    el.innerHTML += `<tr>
      <td class="c-idx num">${i+1}</td>
      <td class="c-name"><span class="dot ${odot}" title="${esc(otitle)}"></span><b>${esc(d.name)}</b><div class="sub num">${esc(d.host)}:${d.port}</div></td>
      <td class="c-auto">${auto}</td>
      <td class="c-last"><span class="num">${fmtTime(d.last_run)}</span><div class="sub">${esc(d.last_status||'Chưa chạy')}</div></td>
      <td class="c-act"><div class="actions">
        ${d.busy ? `<button class="link del" onclick="stopJob(${d.id})">Dừng</button>`
                 : `<button class="link" onclick="downloadNow(${d.id})">Tải file</button>`}
        <button class="link" onclick="callLog(${d.id})">Nhật ký cuộc gọi</button>
        ${canManage() ? `<button class="link" onclick="editDevice(${d.id})">Sửa</button>
        <button class="link del" onclick="delDevice(${d.id})">Xóa</button>` : ''}
      </div></td>
    </tr>`;
  });
  window._devices = devs;
  renderStats(devs);
}
function renderStats(devs){
  const total = devs.length;
  const active = devs.filter(d=>d.busy || d.online===true).length;
  const offline = devs.filter(d=>d.online===false).length;
  $('#st-total').textContent = total;
  $('#st-active').textContent = active;
  $('#st-offline').textContent = offline;
  $('#st-dl').textContent = devs.filter(d=>d.busy).length;
}
const fmtShort = t => { if(!t) return '—'; const d=new Date(t*1000); return `${p2(d.getHours())}:${p2(d.getMinutes())} ${p2(d.getDate())}/${p2(d.getMonth()+1)}`; };
async function loadConnEvents(){
  let evs; try{ evs = await api('/api/conn-events'); }catch(e){ return; }
  const box = $('#conn-events'); if(!box) return;
  if(!Array.isArray(evs) || !evs.length){ box.innerHTML='<div class="empty-sm">Chưa có sự kiện.</div>'; return; }
  box.innerHTML = evs.map(e=>{
    const up = e.up_ts ? `Khôi phục: <b>${fmtShort(e.up_ts)}</b>` : '<span class="t-danger">đang mất kết nối</span>';
    return `<div class="evt ${e.up_ts?'up':'down'}">
      <div class="en">${esc(e.name)}</div>
      <div class="ed">Mất: ${fmtShort(e.down_ts)}<br>${up}</div>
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
  $('#test-result').textContent='';
  $('#modal').classList.remove('hidden');
}
function editDevice(id){ openModal((window._devices||[]).find(x=>x.id===id)); }
$('#btn-add-device').onclick = ()=>openModal({});
$('#btn-cancel').onclick = ()=>$('#modal').classList.add('hidden');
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
  if(!d.host){ $('#test-result').textContent='Nhập IP thiết bị trước.'; $('#f-host').focus(); return; }
  const id=$('#f-id').value; if(id) d.id=+id;   // editing: blank password = dùng mật khẩu đã lưu
  const btn=$('#btn-test'); btn.disabled=true;
  $('#test-result').textContent='Đang kiểm tra...';
  try{
    const r = await api('/api/devices/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
    $('#test-result').textContent = (r.ok?'✓ Kết nối được. ':'✗ Không kết nối được: ')+(r.msg||'');
    $('#test-result').style.color = r.ok ? 'var(--ok)' : 'var(--danger)';
  } finally { btn.disabled=false; }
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
  r.items.forEach((x,i)=>{
    const dir = x.direction==='Gọi đi' ? '<span class="dir out">Gọi đi</span>'
              : x.direction==='Gọi đến' ? '<span class="dir in">Gọi đến</span>' : (x.direction||'');
    tb.innerHTML += `<tr>
      <td class="num">${fmtCall(x.call_time)}</td><td>${dir}</td><td class="num">${esc(x.phone||'-')}</td><td>${esc(x.channel||'-')}</td>
      <td>${esc(x.device_name)}</td><td class="num">${fmtDur(x.duration)}</td><td class="num">${fmtBytes(x.bytes)}</td>
      <td class="c-act"><div class="actions"><button class="link" onclick="recPlay(${i})">Nghe</button>
        <a class="link" href="/api/recordings/${x.id}/download">Tải về</a></div></td>
    </tr>`;
  });
  $('#rec-table').style.display='';
  $('#pager').style.display = r.pages>1 ? 'flex' : 'none';
  $('#pg-info').textContent = `Trang ${r.page}/${r.pages}`;
  $('#pg-prev').disabled = r.page<=1;
  $('#pg-next').disabled = r.page>=r.pages;
}
function recPlay(i){
  const x=(window._recItems||[])[i]; if(!x) return;
  play(x.id, (x.phone||'')+' · '+fmtCall(x.call_time));
}
function play(id,title){
  $('#player-wrap').style.display='block';
  $('#player-title').textContent = title||'';
  const p=$('#player'); p.src='/api/recordings/'+id+'/play'; p.play();
  $('#player-wrap').scrollIntoView({behavior:'smooth',block:'nearest'});
}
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
$('#cl-close').onclick = ()=>{ $('#cl-player').pause(); $('#cl-modal').classList.add('hidden'); };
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
  let h = `<table><thead><tr><th>Thời điểm</th><th>Hướng</th><th>Số ĐT</th><th>Kênh</th><th>Thời lượng</th><th>Dung lượng</th><th></th></tr></thead><tbody>`;
  items.forEach((x,i)=>{
    const dir = x.direction==='Gọi đi' ? '<span class="dir out">Gọi đi</span>'
              : x.direction==='Gọi đến' ? '<span class="dir in">Gọi đến</span>' : (x.direction||'');
    let act;
    if(x.downloaded) act = `<button class="link" onclick="clPlayIdx(${i})">Nghe</button>`;
    else if(x.downloadable) act = `<button id="clbtn${i}" class="link" onclick="clFetch(${i})">Tải về</button>`;
    else act = '<span class="muted">Không có file</span>';
    h += `<tr><td class="num">${fmtCall(x.call_time)}</td><td>${dir}</td><td class="num">${esc(x.phone||'-')}</td><td>${esc(x.channel||'-')}</td>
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
async function loadSettings(){
  if(!isAdmin()) return;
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
    const role = u.is_admin ? 'Quản trị' : (u.can_manage ? 'Quản lý thiết bị' : 'Chỉ xem');
    const scope = u.is_admin || u.all_devices ? 'Tất cả'
                : (u.device_ids.length ? u.device_ids.map(dname).map(esc).join(', ') : 'Chưa gán');
    tb.innerHTML += `<tr>
      <td><b>${esc(u.username)}</b></td><td>${esc(u.full_name||'')}</td>
      <td>${role}</td><td class="sub">${scope}</td>
      <td class="c-act"><div class="actions">
        <button class="link" onclick="editUser(${u.id})">Sửa</button>
        ${u.id===window._me.id ? '' : `<button class="link del" onclick="delUser(${u.id})">Xóa</button>`}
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
$('#btn-change-pw').onclick = async ()=>{
  const old=$('#pw-old').value, nw=$('#pw-new').value;
  if(!old||!nw){ $('#pw-msg').textContent='Nhập đủ hai ô.'; return; }
  const r = await api('/api/me/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({old,new:nw})});
  $('#pw-msg').textContent = r.ok ? 'Đã đổi mật khẩu.' : (r.error||'Lỗi');
  $('#pw-msg').style.color = r.ok ? 'var(--ok)' : 'var(--danger)';
  if(r.ok){ $('#pw-old').value=''; $('#pw-new').value=''; }
};

// ---------------- boot
(async ()=>{
  if(!await loadMe()) return;
  loadDevices();
  loadConnEvents();
  setInterval(()=>{ if($('#tab-devices').classList.contains('active')) loadDevices(); }, 15000);
  // while a job is running, refresh every 3s so progress ("Đang tải 12/340") stays current
  setInterval(()=>{ if($('#tab-devices').classList.contains('active') && (window._devices||[]).some(d=>d.busy)) loadDevices(); }, 3000);
  // the right rail is always visible: refresh overview + connection events every 5s
  setInterval(()=>{ loadDevices(); loadConnEvents(); }, 5000);
})();
