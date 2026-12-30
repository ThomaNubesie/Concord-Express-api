// Driver document review (Thomas, 2026-12-30). Page: /admin/drivers · API: /api/admin/driver-docs (admins only).
// Files live in the private driver-docs bucket; the reviewer opens them through 60-second signed links.
const express = require('express');
const crypto = require('crypto');
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const { sendPushNotification } = require('../lib/push');
const { DOCS, DOC_LABEL, complianceOf } = require('../lib/driverCompliance');

const api = express.Router();
const page = express.Router();

async function requireAdmin(req, res, next) {
  const { data } = await supabase.from('users').select('is_admin').eq('id', req.userId).maybeSingle();
  if (!data?.is_admin) return res.status(403).json({ error: 'Admin access required' });
  next();
}

// GET /api/admin/driver-docs?q=&queue=1 — drivers with documents waiting (default) or matching a search
api.get('/', verifyAuth, requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  let userIds = null;
  if (q) {
    const { data: us } = await supabase.from('users').select('id')
      .or(`full_name.ilike.%${q.replace(/[%,()]/g, '')}%,email.ilike.%${q.replace(/[%,()]/g, '')}%,phone.ilike.%${q.replace(/[%,()]/g, '')}%`).limit(50);
    userIds = (us || []).map(u => u.id);
    if (!userIds.length) return res.json({ drivers: [] });
  }
  let query = supabase.from('driver_profiles').select('*').order('updated_at', { ascending: false }).limit(100);
  if (userIds) query = query.in('user_id', userIds);
  else query = query.or(DOCS.map(d => `${d}_status.eq.uploaded`).join(','));
  const { data: profiles, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  const ids = (profiles || []).map(p => p.user_id);
  const { data: users } = ids.length ? await supabase.from('users').select('id, full_name, email, phone, identity_verified, created_at').in('id', ids) : { data: [] };
  const byId = new Map((users || []).map(u => [u.id, u]));
  res.json({ drivers: (profiles || []).map(p => {
    const u = byId.get(p.user_id) || {};
    const c = complianceOf(p, u);
    return {
      user_id: p.user_id, name: u.full_name, email: u.email, phone: u.phone,
      vehicle: [p.vehicle_year, p.vehicle_make, p.vehicle_model].filter(Boolean).join(' '), vehicle_year: p.vehicle_year,
      face_scan: !c.missing.includes('face_scan'), ok: c.ok, missing: c.missing,
      docs: DOCS.map(d => ({ doc: d, label: DOC_LABEL[d][0], status: c.docs[d], has_file: !!p[`${d}_url`],
        note: p[`${d}_note`] || null, expires_at: p[`${d}_expires_at`] || null })),
    };
  }) });
});

// GET /api/admin/driver-docs/:userId/:doc/file — 60-second private link to the file
api.get('/:userId/:doc/file', verifyAuth, requireAdmin, async (req, res) => {
  const { userId, doc } = req.params;
  if (!DOCS.includes(doc)) return res.status(400).json({ error: 'Unknown document' });
  const { data: p } = await supabase.from('driver_profiles').select(`${doc}_url`).eq('user_id', userId).maybeSingle();
  const path = p?.[`${doc}_url`];
  if (!path || /^https?:/.test(path)) return res.status(404).json({ error: 'No file uploaded' });
  const { data, error } = await supabase.storage.from('driver-docs').createSignedUrl(path, 60);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ url: data.signedUrl });
});

// POST /api/admin/driver-docs/:userId/:doc  { action: 'approve'|'reject', note?, expires_at? (YYYY-MM-DD) }
api.post('/:userId/:doc', verifyAuth, requireAdmin, express.json(), async (req, res) => {
  const { userId, doc } = req.params;
  const { action, note, expires_at } = req.body || {};
  if (!DOCS.includes(doc) || !['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'Bad request' });
  if (action === 'reject' && !String(note || '').trim()) return res.status(400).json({ error: 'Say why it is rejected' });
  if (expires_at && !/^\d{4}-\d{2}-\d{2}$/.test(expires_at)) return res.status(400).json({ error: 'Expiry must be YYYY-MM-DD' });
  const approved = action === 'approve';
  const { error } = await supabase.from('driver_profiles').update({
    [`${doc}_status`]: approved ? 'approved' : 'rejected',
    [`${doc}_note`]: approved ? null : String(note).trim().slice(0, 500),
    [`${doc}_expires_at`]: approved ? (expires_at || null) : null,
    [`${doc}_reviewed_at`]: new Date().toISOString(),
  }).eq('user_id', userId);
  if (error) return res.status(500).json({ error: error.message });
  await supabase.from('driver_doc_reviews').insert({ user_id: userId, doc, action: approved ? 'approved' : 'rejected',
    note: approved ? null : String(note).trim().slice(0, 500), expires_at: approved ? (expires_at || null) : null, actor_id: req.userId });
  const [en, fr] = DOC_LABEL[doc];
  const title = approved ? `✅ ${en} approved · ${fr} approuvé` : `⚠️ ${en} needs a new upload · ${fr} à renvoyer`;
  const body = approved ? 'Thanks — it’s on file. · Merci, c’est enregistré.' : String(note).trim().slice(0, 180);
  await supabase.from('notifications').insert({ user_id: userId, type: 'driver_docs', title, body, is_read: false }).then(() => {}, () => {});
  sendPushNotification(userId, { title, body, data: { screen: '/driver-verification' } }).catch(() => {});
  res.json({ success: true });
});

// ── /admin/drivers — the review page ──────────────────────────────────────────
page.get('/drivers', (req, res) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Content-Security-Policy', [
    "default-src 'none'", `script-src 'nonce-${nonce}'`, `style-src 'nonce-${nonce}'`,
    "connect-src 'self'", "img-src 'self' data:", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; '));
  res.type('html').send(PAGE.replaceAll('__NONCE__', nonce));
});

const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ConcordXpress — driver documents</title>
<style nonce="__NONCE__">
:root{--bg:#07090F;--card:#111827;--bd:#1E2A3A;--t1:#E8EDF5;--t2:#7A8BA6;--ac:#2ECC8F;--red:#FF5C6C;--yl:#F5C842;--bl:#5B9BFF}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--t1);font:15px/1.45 -apple-system,Segoe UI,Roboto,sans-serif}
header{position:sticky;top:0;background:#0B0F18;border-bottom:1px solid var(--bd);padding:14px 20px;display:flex;gap:12px;align-items:center;z-index:2}
h1{font-size:17px;margin:0;flex:1}h1 b{color:var(--ac)}main{max-width:980px;margin:0 auto;padding:20px}
input,button,select{font:inherit;border-radius:10px;border:1px solid var(--bd);background:var(--card);color:var(--t1);padding:9px 12px}
button{cursor:pointer;font-weight:700}button.ok{background:var(--ac);color:#041A0E;border:0}button.no{background:transparent;border-color:var(--red);color:var(--red)}
button.ghost{background:transparent}.card{background:var(--card);border:1px solid var(--bd);border-radius:16px;padding:16px;margin-bottom:14px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.muted{color:var(--t2);font-size:13px}.pill{font-size:11.5px;font-weight:800;border-radius:99px;padding:3px 9px;border:1px solid}
.approved{color:var(--ac);border-color:#2ECC8F66}.uploaded{color:var(--bl);border-color:#5B9BFF66}.rejected,.expired{color:var(--red);border-color:#FF5C6C66}.pending{color:var(--t2);border-color:var(--bd)}
.doc{display:grid;grid-template-columns:1.2fr .8fr 2fr;gap:10px;align-items:center;padding:10px 0;border-top:1px solid var(--bd)}
.acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.acts input{width:140px;padding:7px 9px}.err{color:var(--red)}#login{max-width:380px;margin:60px auto}
html{scrollbar-color:#3A4760 #0B0F18}.mt0{margin-top:0}.f1{flex:1}#coderow{margin-top:10px}
</style></head><body>
<header><h1>CONCORD<b>XPRESS</b> · Driver documents</h1><input id="q" placeholder="Search name, email, phone" hidden><button class="ghost" id="out" hidden>Sign out</button></header>
<main><div id="login" class="card"><h2 class="mt0">Admin sign-in</h2><p class="muted">Enter your admin email; we send a 6-digit code.</p>
<div class="row"><input id="em" type="email" placeholder="you@example.com" class="f1"><button class="ok" id="send">Send code</button></div>
<div class="row" id="coderow" hidden><input id="code" inputmode="numeric" placeholder="123456" class="f1"><button class="ok" id="go">Sign in</button></div>
<p class="err" id="lerr"></p></div><div id="list"></div></main>
<script nonce="__NONCE__">
const $=s=>document.querySelector(s);let T=sessionStorage.getItem('cx_admin')||'';
const api=(p,o={})=>fetch(p,{...o,headers:{'Content-Type':'application/json',Authorization:'Bearer '+T,...(o.headers||{})}}).then(async r=>{const j=await r.json().catch(()=>({}));if(r.status===401||r.status===403){if(T){sessionStorage.removeItem('cx_admin');T='';show();}throw new Error(j.error||'Not allowed')}if(!r.ok)throw new Error(j.error||'Error');return j});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function show(){$('#login').hidden=!!T;$('#q').hidden=!T;$('#out').hidden=!T;if(T)load();else $('#list').innerHTML=''}
$('#send').onclick=async()=>{$('#lerr').textContent='';const r=await fetch('/api/auth/send-email-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('#em').value})});if(r.ok)$('#coderow').hidden=false;else $('#lerr').textContent='Could not send the code.'};
$('#go').onclick=async()=>{$('#lerr').textContent='';const r=await fetch('/api/auth/verify-email-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('#em').value,otp:$('#code').value.trim(),mode:'auto'})});const j=await r.json().catch(()=>({}));if(j.access_token){T=j.access_token;sessionStorage.setItem('cx_admin',T);show()}else $('#lerr').textContent=j.error||'Sign-in failed.'};
$('#out').onclick=()=>{sessionStorage.removeItem('cx_admin');T='';show()};
let tq;$('#q').oninput=()=>{clearTimeout(tq);tq=setTimeout(load,350)};
const MISS={face_scan:'face scan',vehicle_year:'car 2015+',licence:'licence',registration:'registration',insurance:'insurance',safety:'safety cert.',vsc:'vulnerable sector'};
async function load(){const q=$('#q').value.trim();$('#list').innerHTML='<p class="muted">Loading…</p>';
 try{const {drivers}=await api('/api/admin/driver-docs'+(q?'?q='+encodeURIComponent(q):''));
 $('#list').innerHTML=drivers.length?'':'<p class="muted">'+(q?'No driver matches.':'Nothing waiting for review.')+'</p>';
 for(const d of drivers){const el=document.createElement('div');el.className='card';
  el.innerHTML='<div class="row"><div class="f1"><b>'+esc(d.name)+'</b> <span class="muted">'+esc(d.email||'')+' · '+esc(d.phone||'')+'</span><div class="muted">'+esc(d.vehicle||'no vehicle')+(d.vehicle_year&&d.vehicle_year<2015?' <span class="err">· older than 2015</span>':'')+' · face scan: '+(d.face_scan?'✅':'❌')+'</div></div>'+
  '<span class="pill '+(d.ok?'approved':'pending')+'">'+(d.ok?'READY TO DRIVE':'MISSING: '+esc(d.missing.map(m=>MISS[m]||m).join(', ')))+'</span></div>'+
  d.docs.map(x=>'<div class="doc"><div><b>'+esc(x.label)+'</b>'+(x.note?'<div class="muted err">'+esc(x.note)+'</div>':'')+'</div><div><span class="pill '+x.status+'">'+x.status.toUpperCase()+'</span>'+(x.expires_at?'<div class="muted">exp. '+esc(x.expires_at)+'</div>':'')+'</div>'+
   '<div class="acts">'+(x.has_file?'<button class="ghost" data-a="view" data-d="'+x.doc+'">Open</button><input type="date" title="Expiry date (optional)" data-e="'+x.doc+'"><button class="ok" data-a="approve" data-d="'+x.doc+'">Approve</button><button class="no" data-a="reject" data-d="'+x.doc+'">Reject</button>':'<span class="muted">no file</span>')+'</div></div>').join('');
  el.onclick=async e=>{const b=e.target.closest('button');if(!b)return;const doc=b.dataset.d;
   try{if(b.dataset.a==='view'){const w=window.open('about:blank','_blank');const {url}=await api('/api/admin/driver-docs/'+d.user_id+'/'+doc+'/file');w.location=url;return}
    let note=null;if(b.dataset.a==='reject'){note=prompt('Why? The driver sees this message.');if(!note)return}
    const exp=el.querySelector('[data-e="'+doc+'"]').value||null;b.disabled=true;
    await api('/api/admin/driver-docs/'+d.user_id+'/'+doc,{method:'POST',body:JSON.stringify({action:b.dataset.a,note,expires_at:exp})});load()}catch(err){alert(err.message);b.disabled=false}};
  $('#list').appendChild(el)}}catch(err){$('#list').innerHTML='<p class="err">'+esc(err.message)+'</p>'}}
show();
</script></body></html>`;

module.exports = { api, page };
