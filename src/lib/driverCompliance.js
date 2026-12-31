// What a driver must have before posting trips (Thomas, 2026-12-30):
// face scan (Stripe Identity with live selfie), vehicle 2015 or newer, and these documents approved and unexpired:
// driver's licence, vehicle registration, insurance, safety certificate, vulnerable sector check,
// and a real photo of the car (2026-12-31: stock pictures no longer accepted; the approved photo is what passengers see).
// New drivers (profile created after driver_docs_required_since) must comply before their first trip;
// existing drivers from driver_docs_deadline (app_config; empty = not enforced yet).
const supabase = require('./supabase');

const MIN_VEHICLE_YEAR = 2015;
const DOCS = ['car_photo', 'licence', 'registration', 'insurance', 'safety', 'vsc'];
const DOC_LABEL = {
  car_photo:    ['Photo of your car', 'Photo de votre véhicule'],
  licence:      ["Driver's licence", 'Permis de conduire'],
  registration: ['Vehicle registration', 'Immatriculation du véhicule'],
  insurance:    ['Insurance', 'Assurance'],
  safety:       ['Safety certificate', 'Certificat de sécurité'],
  vsc:          ['Vulnerable sector check', 'Vérification des antécédents (secteur vulnérable)'],
  face_scan:    ['Face scan + ID', 'Reconnaissance faciale + pièce d’identité'],
  vehicle_year: [`Vehicle ${MIN_VEHICLE_YEAR} or newer`, `Véhicule ${MIN_VEHICLE_YEAR} ou plus récent`],
};

const today = () => new Date().toISOString().slice(0, 10);

function docState(p, d) {
  const status = p?.[`${d}_status`] || 'pending';
  const exp = p?.[`${d}_expires_at`] || null;
  if (status === 'approved' && exp && exp < today()) return 'expired';
  return status;
}

/** { ok, missing: [keys], docs: {doc: state} } */
function complianceOf(profile, user) {
  const p = profile || {};
  const missing = [];
  if (!(p.identity_verified || user?.identity_verified)) missing.push('face_scan');
  if (!p.vehicle_year || Number(p.vehicle_year) < MIN_VEHICLE_YEAR) missing.push('vehicle_year');
  const docs = {};
  for (const d of DOCS) { docs[d] = docState(p, d); if (docs[d] !== 'approved') missing.push(d); }
  return { ok: missing.length === 0, missing, docs };
}

async function configValues() {
  const { data } = await supabase.from('app_config').select('key, value').in('key', ['driver_docs_required_since', 'driver_docs_deadline']);
  const m = Object.fromEntries((data || []).map(r => [r.key, r.value]));
  return { since: m.driver_docs_required_since || null, deadline: m.driver_docs_deadline || null };
}

/** Is this driver held to the requirements right now? */
async function isEnforced(profile) {
  const { since, deadline } = await configValues();
  if (deadline && Date.now() >= Date.parse(deadline)) return true;
  if (since && (!profile?.created_at || Date.parse(profile.created_at) >= Date.parse(since))) return true;
  return false;
}

module.exports = { MIN_VEHICLE_YEAR, DOCS, DOC_LABEL, complianceOf, isEnforced, configValues };
