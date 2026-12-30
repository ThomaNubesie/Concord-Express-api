// Route seat-price ranges (Thomas, 2026-12-30: "prices should mirror Poparide", "use per km rate").
// 1. ROUTE_PRICES — fixed ranges: Poparide's observed lowest–highest seat price on our 17 core routes
//    (search snapshots 2026-12-30), plus the older US/international table.
// 2. Any other pair of known cities — per-km on the real Mapbox driving distance, a line fitted to those
//    17 Poparide routes: floor ≈ $0.1189/km − 3.47 (min $5), ceiling ≈ $0.1853/km + 3.99.
//    Where Poparide showed prices on that route (OBSERVED), the range is widened to include them.
// The app asks GET /api/routes/quote, so the driver sees exactly what the server will accept.
const CITIES = require('../data/cities.json');

const ROUTE_PRICES = {
  // ── CANADA ────────────────────────────────────────────────────────────────
  'ottawa-montreal':        { floor: 20,    ceiling: 39    },
  'montreal-ottawa':        { floor: 20,    ceiling: 39    },
  'ottawa-toronto':         { floor: 30,    ceiling: 70    },
  'toronto-ottawa':         { floor: 30,    ceiling: 70    },
  'ottawa-kingston':        { floor: 25,    ceiling: 40    },
  'kingston-ottawa':        { floor: 25,    ceiling: 40    },
  'ottawa-cornwall':        { floor: 13,    ceiling: 50    },
  'cornwall-ottawa':        { floor: 13,    ceiling: 50    },
  'ottawa-peterborough':    { floor: 28,    ceiling: 54    },
  'peterborough-ottawa':    { floor: 28,    ceiling: 54    },
  'ottawa-quebec':          { floor: 50,    ceiling: 89    },
  'quebec-ottawa':          { floor: 50,    ceiling: 89    },
  'ottawa-chicoutimi':      { floor: 88,    ceiling: 132    },
  'chicoutimi-ottawa':      { floor: 88,    ceiling: 132    },
  'ottawa-moncton':         { floor: 135,    ceiling: 236   },
  'moncton-ottawa':         { floor: 135,    ceiling: 236   },
  'ottawa-fredericton':     { floor: 130,    ceiling: 199   },
  'fredericton-ottawa':     { floor: 130,    ceiling: 199   },
  'toronto-montreal':       { floor: 49,    ceiling: 85    },
  'montreal-toronto':       { floor: 49,    ceiling: 85    },
  'toronto-kingston':       { floor: 25,    ceiling: 56    },
  'kingston-toronto':       { floor: 25,    ceiling: 56    },
  'toronto-peterborough':   { floor: 18,    ceiling: 32    },
  'peterborough-toronto':   { floor: 18,    ceiling: 32    },
  'montreal-quebec':        { floor: 24,    ceiling: 52    },
  'quebec-montreal':        { floor: 24,    ceiling: 52    },
  'montreal-chicoutimi':    { floor: 47,    ceiling: 71    },
  'chicoutimi-montreal':    { floor: 47,    ceiling: 71    },
  'kingston-montreal':      { floor: 30,    ceiling: 60    },
  'montreal-kingston':      { floor: 30,    ceiling: 60    },
  'cornwall-montreal':      { floor: 16,    ceiling: 25    },
  'montreal-cornwall':      { floor: 16,    ceiling: 25    },
  'moncton-fredericton':    { floor: 21,    ceiling: 37    },
  'fredericton-moncton':    { floor: 21,    ceiling: 37    },

  // ── USA I-95 ───────────────────────────────────────────────────────────────
  'boston-providence':           { floor: 18,   ceiling: 32    },
  'providence-boston':           { floor: 18,   ceiling: 32    },
  'providence-new_haven':        { floor: 22,   ceiling: 38    },
  'new_haven-providence':        { floor: 22,   ceiling: 38    },
  'new_haven-new_york':          { floor: 22,   ceiling: 38    },
  'new_york-new_haven':          { floor: 22,   ceiling: 38    },
  'new_york-philadelphia':       { floor: 25,   ceiling: 45    },
  'philadelphia-new_york':       { floor: 25,   ceiling: 45    },
  'new_york-boston':             { floor: 28,   ceiling: 55    },
  'boston-new_york':             { floor: 28,   ceiling: 55    },
  'new_york-washington_dc':      { floor: 28,   ceiling: 55    },
  'washington_dc-new_york':      { floor: 28,   ceiling: 55    },
  'philadelphia-washington_dc':  { floor: 22,   ceiling: 42    },
  'washington_dc-philadelphia':  { floor: 22,   ceiling: 42    },
  'philadelphia-baltimore':      { floor: 18,   ceiling: 35    },
  'baltimore-philadelphia':      { floor: 18,   ceiling: 35    },
  'washington_dc-baltimore':     { floor: 15,   ceiling: 28    },
  'baltimore-washington_dc':     { floor: 15,   ceiling: 28    },
  'washington_dc-richmond':      { floor: 22,   ceiling: 40    },
  'richmond-washington_dc':      { floor: 22,   ceiling: 40    },
  'richmond-raleigh':            { floor: 30,   ceiling: 58    },
  'raleigh-richmond':            { floor: 30,   ceiling: 58    },
  'raleigh-charlotte':           { floor: 25,   ceiling: 48    },
  'charlotte-raleigh':           { floor: 25,   ceiling: 48    },
  'charlotte-columbia_sc':       { floor: 22,   ceiling: 42    },
  'columbia_sc-charlotte':       { floor: 22,   ceiling: 42    },
  'columbia_sc-savannah':        { floor: 35,   ceiling: 65    },
  'savannah-columbia_sc':        { floor: 35,   ceiling: 65    },
  'savannah-jacksonville':       { floor: 22,   ceiling: 42    },
  'jacksonville-savannah':       { floor: 22,   ceiling: 42    },
  'jacksonville-miami':          { floor: 55,   ceiling: 100   },
  'miami-jacksonville':          { floor: 55,   ceiling: 100   },

  // ── FRANCE ────────────────────────────────────────────────────────────────
  'paris-lyon':                  { floor: 18,   ceiling: 42    },
  'lyon-paris':                  { floor: 18,   ceiling: 42    },
  'paris-marseille':             { floor: 25,   ceiling: 55    },
  'marseille-paris':             { floor: 25,   ceiling: 55    },
  'paris-toulouse':              { floor: 22,   ceiling: 50    },
  'toulouse-paris':              { floor: 22,   ceiling: 50    },
  'paris-bordeaux':              { floor: 20,   ceiling: 48    },
  'bordeaux-paris':              { floor: 20,   ceiling: 48    },
  'paris-nice':                  { floor: 28,   ceiling: 65    },
  'nice-paris':                  { floor: 28,   ceiling: 65    },
  'lyon-marseille':              { floor: 12,   ceiling: 30    },
  'marseille-lyon':              { floor: 12,   ceiling: 30    },
  'lyon-toulouse':               { floor: 18,   ceiling: 38    },
  'toulouse-lyon':               { floor: 18,   ceiling: 38    },
  'bordeaux-toulouse':           { floor: 10,   ceiling: 25    },
  'toulouse-bordeaux':           { floor: 10,   ceiling: 25    },

  // ── UK ────────────────────────────────────────────────────────────────────
  'london-manchester':           { floor: 12,   ceiling: 32    },
  'manchester-london':           { floor: 12,   ceiling: 32    },
  'london-birmingham':           { floor: 8,    ceiling: 22    },
  'birmingham-london':           { floor: 8,    ceiling: 22    },
  'london-edinburgh':            { floor: 22,   ceiling: 55    },
  'edinburgh-london':            { floor: 22,   ceiling: 55    },
  'london-glasgow':              { floor: 22,   ceiling: 55    },
  'glasgow-london':              { floor: 22,   ceiling: 55    },
  'manchester-edinburgh':        { floor: 14,   ceiling: 35    },
  'edinburgh-manchester':        { floor: 14,   ceiling: 35    },
  'manchester-glasgow':          { floor: 12,   ceiling: 28    },
  'glasgow-manchester':          { floor: 12,   ceiling: 28    },
  'birmingham-manchester':       { floor: 8,    ceiling: 20    },
  'manchester-birmingham':       { floor: 8,    ceiling: 20    },

  // ── SENEGAL ───────────────────────────────────────────────────────────────
  'dakar-thies':                 { floor: 1500, ceiling: 3500  },
  'thies-dakar':                 { floor: 1500, ceiling: 3500  },
  'dakar-saint_louis':           { floor: 4500, ceiling: 7500  },
  'saint_louis-dakar':           { floor: 4500, ceiling: 7500  },
  'dakar-touba':                 { floor: 3500, ceiling: 6000  },
  'touba-dakar':                 { floor: 3500, ceiling: 6000  },
  'dakar-ziguinchor':            { floor: 7000, ceiling: 12000 },
  'ziguinchor-dakar':            { floor: 7000, ceiling: 12000 },

  // ── CÔTE D'IVOIRE ─────────────────────────────────────────────────────────
  'abidjan-yamoussoukro':        { floor: 3000, ceiling: 6000  },
  'yamoussoukro-abidjan':        { floor: 3000, ceiling: 6000  },
  'abidjan-bouake':              { floor: 4500, ceiling: 8500  },
  'bouake-abidjan':              { floor: 4500, ceiling: 8500  },
  'abidjan-san_pedro_ci':        { floor: 3500, ceiling: 7000  },
  'san_pedro_ci-abidjan':        { floor: 3500, ceiling: 7000  },
  'yamoussoukro-bouake':         { floor: 2000, ceiling: 4500  },
  'bouake-yamoussoukro':         { floor: 2000, ceiling: 4500  },

  // ── GHANA ─────────────────────────────────────────────────────────────────
  'accra-kumasi':                { floor: 45,   ceiling: 85    },
  'kumasi-accra':                { floor: 45,   ceiling: 85    },
  'accra-tamale':                { floor: 90,   ceiling: 160   },
  'tamale-accra':                { floor: 90,   ceiling: 160   },
  'accra-takoradi':              { floor: 38,   ceiling: 75    },
  'takoradi-accra':              { floor: 38,   ceiling: 75    },
  'accra-cape_coast':            { floor: 25,   ceiling: 55    },
  'cape_coast-accra':            { floor: 25,   ceiling: 55    },
  'kumasi-tamale':               { floor: 55,   ceiling: 100   },
  'tamale-kumasi':               { floor: 55,   ceiling: 100   },

  // ── NIGERIA ───────────────────────────────────────────────────────────────
  'lagos-abuja':                 { floor: 22000, ceiling: 40000 },
  'abuja-lagos':                 { floor: 22000, ceiling: 40000 },
  'lagos-ibadan':                { floor: 2500,  ceiling: 5500  },
  'ibadan-lagos':                { floor: 2500,  ceiling: 5500  },
  'lagos-benin_city':            { floor: 5000,  ceiling: 10000 },
  'benin_city-lagos':            { floor: 5000,  ceiling: 10000 },
  'abuja-kano':                  { floor: 7000,  ceiling: 14000 },
  'kano-abuja':                  { floor: 7000,  ceiling: 14000 },
  'abuja-enugu':                 { floor: 6000,  ceiling: 12000 },
  'enugu-abuja':                 { floor: 6000,  ceiling: 12000 },
  'lagos-port_harcourt':         { floor: 8000,  ceiling: 16000 },
  'port_harcourt-lagos':         { floor: 8000,  ceiling: 16000 },
  'port_harcourt-enugu':         { floor: 4000,  ceiling: 9000  },
  'enugu-port_harcourt':         { floor: 4000,  ceiling: 9000  },

  // ── CAMEROON ──────────────────────────────────────────────────────────────
  'douala-yaounde':              { floor: 3500,  ceiling: 8000  },
  'yaounde-douala':              { floor: 3500,  ceiling: 8000  },
  'douala-bafoussam':            { floor: 3000,  ceiling: 6500  },
  'bafoussam-douala':            { floor: 3000,  ceiling: 6500  },
  'yaounde-bafoussam':           { floor: 2500,  ceiling: 5500  },
  'bafoussam-yaounde':           { floor: 2500,  ceiling: 5500  },
  'douala-bamenda':              { floor: 3500,  ceiling: 7500  },
  'bamenda-douala':              { floor: 3500,  ceiling: 7500  },
  'yaounde-garoua':              { floor: 7000,  ceiling: 15000 },
  'garoua-yaounde':              { floor: 7000,  ceiling: 15000 },

  // ── KENYA ─────────────────────────────────────────────────────────────────
  'nairobi-mombasa':             { floor: 1800,  ceiling: 3500  },
  'mombasa-nairobi':             { floor: 1800,  ceiling: 3500  },
  'nairobi-kisumu':              { floor: 1500,  ceiling: 3200  },
  'kisumu-nairobi':              { floor: 1500,  ceiling: 3200  },
  'nairobi-nakuru':              { floor: 500,   ceiling: 1200  },
  'nakuru-nairobi':              { floor: 500,   ceiling: 1200  },
  'nairobi-eldoret':             { floor: 900,   ceiling: 2000  },
  'eldoret-nairobi':             { floor: 900,   ceiling: 2000  },
  'nairobi-thika':               { floor: 200,   ceiling: 500   },
  'thika-nairobi':               { floor: 200,   ceiling: 500   },
  'mombasa-kisumu':              { floor: 2500,  ceiling: 5000  },
  'kisumu-mombasa':              { floor: 2500,  ceiling: 5000  },

  // ── RWANDA ────────────────────────────────────────────────────────────────
  'kigali-butare':               { floor: 2000,  ceiling: 4500  },
  'butare-kigali':               { floor: 2000,  ceiling: 4500  },
  'kigali-gisenyi':              { floor: 2500,  ceiling: 5500  },
  'gisenyi-kigali':              { floor: 2500,  ceiling: 5500  },
  'kigali-rwamagana':            { floor: 1000,  ceiling: 2500  },
  'rwamagana-kigali':            { floor: 1000,  ceiling: 2500  },

  // ── MOROCCO ───────────────────────────────────────────────────────────────
  'casablanca-rabat':            { floor: 55,    ceiling: 110   },
  'rabat-casablanca':            { floor: 55,    ceiling: 110   },
  'casablanca-marrakech':        { floor: 90,    ceiling: 175   },
  'marrakech-casablanca':        { floor: 90,    ceiling: 175   },
  'casablanca-fes':              { floor: 100,   ceiling: 195   },
  'fes-casablanca':              { floor: 100,   ceiling: 195   },
  'casablanca-tangier':          { floor: 110,   ceiling: 200   },
  'tangier-casablanca':          { floor: 110,   ceiling: 200   },
  'rabat-fes':                   { floor: 70,    ceiling: 140   },
  'fes-rabat':                   { floor: 70,    ceiling: 140   },
  'rabat-tangier':               { floor: 75,    ceiling: 145   },
  'tangier-rabat':               { floor: 75,    ceiling: 145   },
  'marrakech-agadir':            { floor: 65,    ceiling: 130   },
  'agadir-marrakech':            { floor: 65,    ceiling: 130   },
  'fes-tangier':                 { floor: 65,    ceiling: 125   },
  'tangier-fes':                 { floor: 65,    ceiling: 125   },
};
// Poparide prices seen on other routes (2026-12-30 search snapshots): [a, b, lowest, highest]; applies both ways.
const OBSERVED = [
  ['toronto','gatineau',50,50],['toronto','calgary',245,245],['montreal','st_catharines',100,100],['montreal','moncton',119,130],
  ['montreal','fredericton',100,130],['montreal','sherbrooke',20,25],['montreal','riviere_du_loup',55,60],['montreal','gatineau',23,35],
  ['ottawa','trois_rivieres',31,50],['kingston','burlington',29,29],['london_on','waterloo',21,35],['kitchener','london_on',19,21],
  ['windsor','toronto',50,50],['sudbury','thunder_bay',90,90],['sudbury','north_bay',23,24],['barrie','niagara_falls',20,21],
  ['barrie','peterborough',20,30],['fergus','burlington',9,9],['burlington','sarnia',23,23],['brampton','montreal',70,70],
  ['quebec','sherbrooke',20,35],['quebec','gatineau',55,55],['quebec','riviere_du_loup',30,30],['trois_rivieres','gatineau',60,60],
  ['gatineau','chicoutimi',88,88],['riviere_du_loup','levis',19,20],['halifax','quebec',115,115],['halifax','truro',17,17],
  ['halifax','toronto',150,155],['halifax','fredericton',70,70],['halifax','windsor_ns',8,8],['halifax','montreal',150,150],
  ['halifax','moncton',45,45],['dartmouth','moncton',40,40],['new_glasgow','halifax',29,29],['sydney','antigonish',19,39],
  ['charlottetown','borden_carleton',7,7],['bathurst','miramichi',10,10],['gander','corner_brook',70,70],
  ['swift_current','winnipeg',70,120],['portage_la_prairie','winnipeg',16,16],['dauphin','winnipeg',30,30],['thunder_bay','winnipeg',60,60],
  ['winnipeg','brandon',39,39],['portage_la_prairie','brandon',13,13],['saskatoon','regina',40,40],['regina','winnipeg',53,60],
  ['regina','prince_albert',60,60],['edmonton','calgary',35,40],['st_albert','calgary',35,35],['edmonton','airdrie',40,40],
  ['calgary','banff',23,26],['calgary','fort_saskatchewan',60,60],['red_deer','grande_prairie',60,60],['edmonton','fort_mcmurray',60,60],
  ['sherwood_park','fort_mcmurray',33,33],['calgary','fort_mcmurray',100,100],['vancouver','kelowna',50,50],['burnaby','kelowna',40,55],
  ['vancouver','west_kelowna',55,55],['burnaby','west_kelowna',49,49],['west_vancouver','kelowna',65,65],['vancouver','whistler',18,18],
  ['north_vancouver','whistler',24,24],['west_vancouver','whistler',23,23],['kamloops','prince_george',60,60],['dawson_city','whitehorse',38,38],
  ['dallas','austin',10,37],['san_antonio','dallas',38,38],['houston','austin',30,30],['ottawa','sudbury',75,95],['ottawa','north_bay',55,72],
  ['ottawa','sherbrooke',45,50],['ottawa','halifax',152,169],['ottawa','levis',55,55],['ottawa','mississauga',65,65],['ottawa','waterloo',75,75],
  ['ottawa','richmond_hill',45,45],['toronto','sudbury',60,70],['toronto','oshawa',8,8],['toronto','windsor',50,50],['toronto','quebec',110,110],
  ['toronto','st_catharines',24,24],['montreal','trois_rivieres',20,30],['montreal','rimouski',60,70],['quebec','rimouski',25,40],
  ['quebec','trois_rivieres',13,26],['quebec','chicoutimi',18,43],['gatineau','kingston',25,35],['gatineau','cornwall',14,14],
  ['gatineau','fredericton',170,170],['gatineau','sudbury',80,80],['gatineau','sherbrooke',45,45],['gatineau','north_bay',60,60],
  ['moncton','gatineau',83,83],['montreal','sudbury',110,110],['saskatoon','brandon',23,23],
];
const OBS = new Map();
for (const [a, b, lo, hi] of OBSERVED) { OBS.set(`${a}-${b}`, [lo, hi]); OBS.set(`${b}-${a}`, [lo, hi]); }

const BY_ID = new Map(CITIES.map(c => [c.id, c]));
const perKm = km => {
  const floor = Math.max(5, Math.round(-3.47 + 0.1189 * km));
  return { floor, ceiling: Math.max(floor + 10, Math.round(3.99 + 0.1853 * km)) };
};

// Real driving distance from Mapbox, cached per pair. If Mapbox can't answer, straight-line × 1.25 (marked estimated).
const distCache = new Map();
function haversineKm(a, b) {
  const R = 6371, r = x => x * Math.PI / 180;
  const d = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(d));
}
async function drivingKm(a, b) {
  const key = [a.id, b.id].sort().join('|');
  if (distCache.has(key)) return distCache.get(key);
  let out = null;
  try {
    if (process.env.MAPBOX_TOKEN) {
      const r = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false&access_token=${process.env.MAPBOX_TOKEN}`,
        { signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (j.routes?.[0]) out = { km: Math.round(j.routes[0].distance / 1000), minutes: Math.round(j.routes[0].duration / 60), estimated: false };
    }
  } catch { /* fall through */ }
  if (!out) { const km = Math.round(haversineKm(a, b) * 1.25); out = { km, minutes: Math.round(km / 85 * 60), estimated: true }; }
  if (!out.estimated) distCache.set(key, out);
  return out;
}

/** { floor, ceiling, km, minutes, source: 'poparide' | 'per_km' | 'default', estimated } */
async function routeQuote(from, to) {
  from = String(from || '').toLowerCase(); to = String(to || '').toLowerCase();
  const a = BY_ID.get(from), b = BY_ID.get(to);
  const fixed = ROUTE_PRICES[`${from}-${to}`];
  const dist = a && b ? await drivingKm(a, b) : null;
  if (fixed) return { ...fixed, km: dist?.km ?? null, minutes: dist?.minutes ?? null, source: 'poparide', estimated: !!dist?.estimated };
  if (!dist) return { floor: 15, ceiling: 80, km: null, minutes: null, source: 'default', estimated: true };
  let { floor, ceiling } = perKm(dist.km);
  const obs = OBS.get(`${from}-${to}`);
  if (obs) { floor = Math.min(floor, obs[0]); ceiling = Math.max(ceiling, obs[1]); }
  return { floor, ceiling, km: dist.km, minutes: dist.minutes, source: obs ? 'poparide' : 'per_km', estimated: dist.estimated };
}

const cityById = id => BY_ID.get(String(id || '').toLowerCase()) || null;

module.exports = { routeQuote, perKm, cityById, ROUTE_PRICES, CITIES };
