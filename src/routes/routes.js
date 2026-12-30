// GET /api/routes/quote?from=ottawa&to=sudbury — the seat-price range, driving distance and time
// the server will accept for a trip on that route (see lib/routePricing.js). Same numbers POST /api/trips enforces.
const express = require('express');
const { routeQuote, cityById } = require('../lib/routePricing');
const router = express.Router();

router.get('/quote', async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to || from === to) return res.status(400).json({ error: 'from and to required' });
  if (!cityById(from) || !cityById(to)) return res.status(404).json({ error: 'Unknown city' });
  res.json(await routeQuote(from, to));
});

module.exports = router;
