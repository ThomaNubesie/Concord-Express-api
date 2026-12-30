process.env.JWT_SECRET = 'test_secret_events';
jest.mock('../src/lib/supabase', () => ({ from: () => ({ insert: async () => ({}) }) }));
const { _scrub } = require('../src/routes/events');

describe('event props scrubbing (no contact details ever stored)', () => {
  it('keeps small safe values', () => {
    expect(_scrub({ channel: 'phone', step: 'vehicle', results: 4, isNew: true })).toEqual({ channel: 'phone', step: 'vehicle', results: 4, isNew: true });
  });
  it('drops keys that could hold personal data', () => {
    expect(_scrub({ phone: '+16135550000', email: 'a@b.ca', full_name: 'X', lat: 45.4, otp: '123456' })).toEqual({});
  });
  it('drops values that look like emails or phone numbers under innocent keys', () => {
    expect(_scrub({ note: 'call me 613 555 0192', who: 'x@y.com', city: 'Ottawa' })).toEqual({ city: 'Ottawa' });
  });
});
