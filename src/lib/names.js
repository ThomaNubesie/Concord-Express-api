// Keep accents and non-Latin scripts (Amélie, Nguyễn, عائشة); drop control chars and markup.
const cleanName = (n) => String(n || '').normalize('NFC').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
module.exports = { cleanName };
