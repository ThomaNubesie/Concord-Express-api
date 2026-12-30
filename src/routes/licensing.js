// GET /api/licensing — official texts for the driver "Permis et lois / Licensing" screen (cx_licensing_docs).
const express = require('express');
const supabase = require('../lib/supabase');
const { verifyAuth } = require('../middleware/auth');
const router = express.Router();

router.get('/', verifyAuth, async (req, res) => {
  const { data, error } = await supabase.from('cx_licensing_docs').select('*').eq('active', true).order('sort');
  if (error) return res.status(500).json({ error: 'Could not load' });
  res.json({ docs: (data || []).map(({ active, updated_at, ...d }) => d) });
});

module.exports = router;
