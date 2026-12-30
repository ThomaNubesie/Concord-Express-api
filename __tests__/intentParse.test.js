const { parseIntent } = require('../src/lib/intentParse');
const now = new Date('2026-12-30T12:00:00');
test('EN with date and seats', () => {
  expect(parseIntent('Ottawa to Montreal tomorrow 2 seats', 'ottawa', now)).toEqual({ from_city: 'ottawa', to_city: 'montreal', date: '2026-12-31', seats: 2, priority: null });
});
test('FR with weekday and seat word', () => {
  expect(parseIntent('de Gatineau à Québec vendredi deux places', 'ottawa', now)).toMatchObject({ from_city: 'gatineau', to_city: 'quebec', date: '2027-01-01', seats: 2 });
});
test('only a destination uses home city', () => {
  expect(parseIntent('I need a ride to Sudbury', 'ottawa', now)).toMatchObject({ from_city: 'ottawa', to_city: 'sudbury' });
});
test('longest city name wins', () => {
  expect(parseIntent('cheapest from Toronto to North Vancouver', null, now)).toMatchObject({ from_city: 'toronto', to_city: 'north_vancouver', priority: 'price' });
});
