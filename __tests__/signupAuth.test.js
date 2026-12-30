process.env.JWT_SECRET = 'test_secret_signup';
const jwt = require('jsonwebtoken');
const { verifyAuth } = require('../src/middleware/auth');
const { cleanName } = require('../src/lib/names');

jest.mock('../src/lib/supabase', () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { account_suspended: false } }) }) }) }),
}));

// verifyAuth checks suspension asynchronously, so wait for next() or a response.
const run = (token) => new Promise((resolve) => {
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = { code: 200, status(c) { this.code = c; return this; }, json() { resolve({ passed: false, code: this.code, req }); return this; } };
  verifyAuth(req, res, () => resolve({ passed: true, code: res.code, req }));
});

describe('verifyAuth', () => {
  it('accepts a normal login token', async () => {
    const r = await run(jwt.sign({ sub: 'user-1' }, process.env.JWT_SECRET));
    expect(r.passed).toBe(true);
    expect(r.req.userId).toBe('user-1');
  });
  it('refuses a sign-up token (code entered, account not created yet)', async () => {
    const r = await run(jwt.sign({ purpose: 'signup', phone: '+16135550000' }, process.env.JWT_SECRET));
    expect(r.passed).toBe(false);
    expect(r.code).toBe(401);
  });
  it('refuses a token that names no user', async () => {
    const r = await run(jwt.sign({ foo: 1 }, process.env.JWT_SECRET));
    expect(r.passed).toBe(false);
  });
});

describe('cleanName', () => {
  it('keeps accents and other scripts', () => {
    expect(cleanName('  Amélie   Côté ')).toBe('Amélie Côté');
    expect(cleanName('Nguyễn Văn')).toBe('Nguyễn Văn');
    expect(cleanName('عائشة')).toBe('عائشة');
  });
  it('drops markup and control characters', () => {
    expect(cleanName('<b>Tom</b>\n')).toBe('bTom/b');
  });
});
