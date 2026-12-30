// Live-trip share links.
//   POST /api/track/share  {trip_id}  (driver or booked passenger) → { url, expires_at }
//   GET  /track/:token                public page (map + car + last update), no login
//   GET  /track/:token/data           JSON polled by that page every 5 s
const express = require('express');
const crypto = require('crypto');
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const { canSeeTripLocation } = require('../lib/tripAccess');

const BASE = process.env.PUBLIC_TRACK_BASE || 'https://concord-express-api-production.up.railway.app';
const CITY = { ottawa: 'Ottawa', montreal: 'Montréal', toronto: 'Toronto', gatineau: 'Gatineau', quebec: 'Québec', kingston: 'Kingston' };
const cityName = c => CITY[String(c || '').toLowerCase()] || String(c || '').replace(/(^|[-_ ])(\w)/g, (m, s, l) => (s ? ' ' : '') + l.toUpperCase());

const api = express.Router();
api.post('/share', verifyAuth, async (req, res) => {
  try {
    const tripId = req.body?.trip_id;
    if (!(await canSeeTripLocation(tripId, req.userId))) return res.status(403).json({ error: 'Not your trip' });
    // Reuse a link this person already made for this trip if it is still valid.
    const { data: existing } = await supabase.from('trip_shares').select('token, expires_at')
      .eq('trip_id', tripId).eq('created_by', req.userId).gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(1);
    let row = existing?.[0];
    if (!row) {
      row = { token: crypto.randomBytes(9).toString('base64url'), expires_at: new Date(Date.now() + 24 * 3600e3).toISOString() };
      const { error } = await supabase.from('trip_shares').insert({ ...row, trip_id: tripId, created_by: req.userId });
      if (error) throw error;
    }
    res.json({ url: `${BASE}/track/${row.token}`, expires_at: row.expires_at });
  } catch (err) {
    console.error('[track/share]', err.message);
    res.status(500).json({ error: 'Could not create the link' });
  }
});

const pub = express.Router();

async function lookup(token) {
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(token || '')) return null;
  const { data: share } = await supabase.from('trip_shares').select('trip_id, expires_at').eq('token', token).maybeSingle();
  if (!share || new Date(share.expires_at) < new Date()) return null;
  return share;
}

pub.get('/:token/data', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const share = await lookup(req.params.token);
    if (!share) return res.status(410).json({ status: 'expired' });
    const { data: trip } = await supabase.from('trips')
      .select('id, status, from_city, to_city, departure_at, driver_id, vehicle_make, vehicle_model, vehicle_color, vehicle_plate, driver:users!trips_driver_id_fkey(full_name, driver_profile:driver_profiles(vehicle_make, vehicle_model, vehicle_color, vehicle_plate))')
      .eq('id', share.trip_id).maybeSingle();
    if (!trip) return res.status(410).json({ status: 'expired' });
    const dp = Array.isArray(trip.driver?.driver_profile) ? trip.driver.driver_profile[0] : trip.driver?.driver_profile || {};
    const ended = ['completed', 'cancelled'].includes(trip.status);
    let location = null;
    if (!ended) {
      const { data: loc } = await supabase.from('driver_locations').select('lat, lng, heading, updated_at')
        .eq('trip_id', trip.id).order('updated_at', { ascending: false }).limit(1).maybeSingle();
      location = loc || null;
    }
    res.json({
      status: ended ? trip.status : trip.status || 'scheduled',
      from: cityName(trip.from_city), to: cityName(trip.to_city),
      driver: (trip.driver?.full_name || '').split(' ')[0] || null,
      car: {
        make: trip.vehicle_make || dp?.vehicle_make || null, model: trip.vehicle_model || dp?.vehicle_model || null,
        color: trip.vehicle_color || dp?.vehicle_color || null, plate: trip.vehicle_plate || dp?.vehicle_plate || null,
      },
      location, expires_at: share.expires_at, now: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[track/data]', err.message);
    res.status(500).json({ status: 'error' });
  }
});

pub.get('/:token', async (req, res) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex');
  // Page-specific policy (the API's default helmet CSP would block the map).
  res.set('Content-Security-Policy', [
    "default-src 'self'",
    `script-src 'self' https://unpkg.com 'nonce-${nonce}'`,
    "style-src 'self' https://unpkg.com 'unsafe-inline'",
    "img-src 'self' data: https://*.tile.openstreetmap.org https://unpkg.com",
    "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'",
  ].join('; '));
  res.type('html').send(PAGE.replace('<script>\nconst fr', `<script nonce="${nonce}">\nconst fr`));
});

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>ConcordXpress · Live trip</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
:root{--bg:#07090F;--card:#111827;--line:#1E2A3A;--t1:#E8EDF5;--t2:#7A8BA6;--acc:#2ECC8F;--yel:#F5C842;--red:#F5706A}
*{box-sizing:border-box;margin:0}html,body{height:100%;background:var(--bg);color:var(--t1);font:15px/1.4 -apple-system,Segoe UI,Roboto,sans-serif}
#map{position:absolute;inset:0}
.top{position:absolute;top:0;left:0;right:0;z-index:1100;padding:calc(env(safe-area-inset-top) + 12px) 14px 0}
.brand{display:inline-flex;gap:8px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:99px;padding:7px 12px;font-weight:900;letter-spacing:2px;font-size:12px}
.brand b{color:var(--acc)}
.sheet{position:absolute;left:0;right:0;bottom:0;z-index:1100;background:var(--card);border-top:1px solid var(--line);border-radius:22px 22px 0 0;padding:16px 18px calc(env(safe-area-inset-bottom) + 18px)}
.route{font-size:20px;font-weight:900}.muted{color:var(--t2);font-size:13px}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:800;padding:4px 10px;border-radius:99px;margin-top:8px}
.dot{width:8px;height:8px;border-radius:50%}
.car{display:flex;justify-content:space-between;align-items:center;margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}
.plate{font-weight:900;letter-spacing:2px;background:#fff;color:#111;border-radius:6px;padding:4px 9px}
.msg{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:30px;z-index:1200;background:var(--bg)}
</style></head><body>
<div id="map"></div>
<div class="top"><span class="brand">CONCORD<b>XPRESS</b></span></div>
<div class="sheet"><div class="route" id="route">…</div><div class="muted" id="sub"></div><div id="pill"></div><div class="car" id="car" style="display:none"></div></div>
<div class="msg" id="msg" style="display:none"></div>
<script>
const fr=(navigator.language||'').toLowerCase().startsWith('fr');
const L_=fr?{live:'En direct',seen:'Vu il y a ',lost:'Signal perdu — vu il y a ',wait:'En attente de la position du véhicule…',done:'Trajet terminé',cancel:'Trajet annulé',exp:'Ce lien a expiré.',driver:'Conducteur',sec:' s',min:' min'}
 :{live:'Live',seen:'Last seen ',lost:'Signal lost — last seen ',wait:'Waiting for the car’s position…',done:'Trip completed',cancel:'Trip cancelled',exp:'This link has expired.',driver:'Driver',sec:'s ago',min:' min ago'};
const token=location.pathname.split('/').filter(Boolean).pop();
const map=L.map('map',{zoomControl:false,attributionControl:false}).setView([45.42,-75.69],11);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:18,attribution:'© OpenStreetMap'}).addTo(map);
L.control.attribution({position:'topright',prefix:false}).addAttribution('© OpenStreetMap').addTo(map);
const icon=L.divIcon({className:'',html:'<div style="width:22px;height:22px;border-radius:50%;background:#2ECC8F;border:3px solid #fff;box-shadow:0 0 0 6px rgba(46,204,143,.3)"></div>',iconSize:[22,22],iconAnchor:[11,11]});
let marker=null,first=true;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function ago(ms){const s=Math.max(0,Math.round(ms/1000));return s<60?(fr?s+L_.sec:s+L_.sec):(Math.round(s/60)+L_.min)}
async function tick(){
  try{
    const r=await fetch('/track/'+token+'/data',{cache:'no-store'});
    const d=await r.json();
    if(r.status===410||d.status==='expired'){show(L_.exp);return false}
    document.getElementById('route').textContent=d.from+' → '+d.to;
    const c=d.car||{};const carTxt=[c.make,c.model].filter(Boolean).join(' ')+(c.color?' · '+c.color:'');
    const carEl=document.getElementById('car');
    if(carTxt.trim()||c.plate){carEl.style.display='flex';carEl.innerHTML='<div><div class="muted">'+esc(d.driver?L_.driver+' · '+d.driver:'')+'</div><div style="font-weight:800">'+esc(carTxt)+'</div></div>'+(c.plate?'<span class="plate">'+esc(c.plate)+'</span>':'')}
    const pill=document.getElementById('pill');
    if(d.status==='completed'||d.status==='cancelled'){document.getElementById('sub').textContent=d.status==='completed'?L_.done:L_.cancel;pill.innerHTML='';return false}
    if(!d.location){pill.innerHTML='<span class="pill" style="background:#1A2235;color:#7A8BA6">'+L_.wait+'</span>';return true}
    const age=Date.parse(d.now)-Date.parse(d.location.updated_at);
    const col=age<30000?'#2ECC8F':age<300000?'#F5C842':'#F5706A';
    const txt=age<30000?L_.live:(age<300000?L_.seen:L_.lost)+ago(age);
    pill.innerHTML='<span class="pill" style="background:'+col+'22;color:'+col+'"><span class="dot" style="background:'+col+'"></span>'+txt+'</span>';
    const ll=[d.location.lat,d.location.lng];
    if(!marker)marker=L.marker(ll,{icon}).addTo(map);else marker.setLatLng(ll);
    if(first){map.setView(ll,14);first=false}
    return true;
  }catch(e){return true}
}
function show(t){const m=document.getElementById('msg');m.textContent=t;m.style.display='flex'}
(async function loop(){if(await tick())setTimeout(loop,5000)})();
</script></body></html>`;

module.exports = { api, pub };
