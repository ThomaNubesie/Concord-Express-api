const { complianceOf } = require('../src/lib/driverCompliance');
const full = { identity_verified: true, vehicle_year: 2016,
  licence_status: 'approved', registration_status: 'approved', insurance_status: 'approved', safety_status: 'approved', vsc_status: 'approved' };
test('all present → ok', () => { expect(complianceOf(full).ok).toBe(true); });
test('2014 car fails', () => { expect(complianceOf({ ...full, vehicle_year: 2014 }).missing).toEqual(['vehicle_year']); });
test('expired insurance fails', () => {
  expect(complianceOf({ ...full, insurance_expires_at: '2020-01-01' }).missing).toEqual(['insurance']);
});
test('no face scan, docs only uploaded', () => {
  expect(complianceOf({ ...full, identity_verified: false, vsc_status: 'uploaded' }).missing).toEqual(['face_scan', 'vsc']);
});
