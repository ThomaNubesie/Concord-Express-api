jest.mock('../src/lib/supabase', () => ({}));
const { priceFor } = require('../src/lib/driverSubscription');

describe('driver subscription price', () => {
  it('is $20 + 13% HST in Ontario', () => {
    expect(priceFor(false, 'ON')).toMatchObject({ subtotal_cents: 2000, tax_cents: 260, total_cents: 2260 });
  });
  it('is $10 + tax for founding drivers', () => {
    expect(priceFor(true, 'ON')).toMatchObject({ subtotal_cents: 1000, total_cents: 1130 });
  });
  it('uses QST+GST in Québec and defaults unknown provinces to Ontario', () => {
    expect(priceFor(false, 'qc').total_cents).toBe(2300);
    expect(priceFor(false, null).province).toBe('ON');
  });
});
