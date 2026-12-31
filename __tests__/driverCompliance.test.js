const { complianceOf } = require('../src/lib/driverCompliance');
const full = { identity_verified: true, vehicle_year: 2016,
  car_photo_status: 'approved', licence_status: 'approved', registration_status: 'approved', insurance_status: 'approved', safety_status: 'approved', vsc_status: 'approved' };
test('all present → ok', () => { expect(complianceOf(full).ok).toBe(true); });
test('2014 car fails', () => { expect(complianceOf({ ...full, vehicle_year: 2014 }).missing).toEqual(['vehicle_year']); });
test('expired insurance fails', () => {
  expect(complianceOf({ ...full, insurance_expires_at: '2020-01-01' }).missing).toEqual(['insurance']);
});
test('no face scan, docs only uploaded', () => {
  expect(complianceOf({ ...full, identity_verified: false, vsc_status: 'uploaded' }).missing).toEqual(['face_scan', 'vsc']);
});
test('missing car photo fails (required since 2026-12-31)', () => {
  expect(complianceOf({ ...full, car_photo_status: 'uploaded' }).missing).toEqual(['car_photo']);
});
const { carChanged } = require('../src/lib/carPhoto');
test('changing the plate or model means a new car photo', () => {
  const cur = { vehicle_make: 'Toyota', vehicle_model: 'RAV4', vehicle_plate: 'ABCD 123' };
  expect(carChanged(cur, { vehicle_plate: 'abcd123' })).toBe(false);
  expect(carChanged(cur, { vehicle_plate: 'WXYZ 999' })).toBe(true);
  expect(carChanged(cur, { vehicle_model: 'Corolla' })).toBe(true);
  expect(carChanged(cur, { vehicle_color: 'red' })).toBe(false);
  expect(carChanged(null, { vehicle_plate: 'X' })).toBe(false);
});
