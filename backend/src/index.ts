import express from 'express';
import cors from 'cors';
import { router } from './routes.ts';

const app = express();

// Allowed browser origins (Angular dev server by default). Comma-separated env override.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGIN || 'http://localhost:4200').split(',').map((s) => s.trim());

app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: '256kb' }));

// CSRF-to-localhost guard: /api/test spawns docker, so reject any request whose
// Origin is present but not allow-listed (a cross-site browser POST). Requests
// with no Origin header (curl, server-to-server) are allowed through.
app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (origin && !ALLOWED_ORIGINS.includes(origin)) {
    return res.status(403).json({ ok: false, error: 'origin tidak diizinkan' });
  }
  next();
});

app.use('/api', router);
app.get('/api/health', (_req, res) => res.json({ ok: true }));

// Bind loopback only — this is a local dev tool that runs docker; do not expose on the network.
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
app.listen(port, host, () => console.log(`Cerbos Generator backend on http://${host}:${port}`));
