import crypto from 'node:crypto';
import express from 'express';
import { benchmarkStagingEnabled } from '../config/benchmark.js';
import { invalidateResultCache } from '../services/resultCache.js';

const router = express.Router();

router.post('/cache/reset', async (req, res) => {
  const expectedToken = process.env.BENCHMARK_CONTROL_TOKEN;
  const providedToken = req.get('authorization')?.replace(/^Bearer\s+/i, '');

  if (!benchmarkStagingEnabled || !expectedToken || !providedToken) {
    return res.sendStatus(404);
  }

  const expected = Buffer.from(expectedToken);
  const provided = Buffer.from(providedToken);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    return res.sendStatus(401);
  }

  try {
    const deleted = await invalidateResultCache('results:*');
    return res.json({ deleted });
  } catch {
    return res.status(500).json({ error: 'Cache reset failed' });
  }
});

export default router;
