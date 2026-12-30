process.env.JWT_SECRET = 'test_secret_signup';
const jwt = require('jsonwebtoken');
const { verifyAuth } = require('../src/middleware/auth');
const { cleanName } = require('../src/lib/names');

const run = (token) => {
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = { code: 200, status(c) { this.code = c; return this; }, json() { return this; } };
  let passed = false;
  verifyAuth(req, res, () => { passed = true; });
  return { passed, code: res.code, req };
};

describe('verifyAuth', () => {
  it('accepts a normal login token', () => {
    const r = run(jwt.sign({ sub: 'user-1' }, process.env.JWT_SECRET));
    expect(r.passed).toBe(true);
    expect(r.req.userId).toBe('user-1');
  });
  it('refuses a sign-up token (code entered, account not created yet)', () => {
    const r = run(jwt.sign({ purpose: 'signup', phone: '+16135550000' }, process.env.JWT_SECRET));
    expect(r.passed).toBe(false);
    expect(r.code).toBe(401);
  });
  it('refuses a token that names no user', () => {
    const r = run(jwt.sign({ foo: 1 }, process.env.JWT_SECRET));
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
