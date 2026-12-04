import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ensureConnected,
  isBaileysReady,
  sendOtpText,
  initBot,
  getPairingStatus,
  requestPairingCode,
  resetPairing,
} from './baileys.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const PORT = Number(process.env.PORT) || 4001;
const BOT_SHARED_SECRET = process.env.BOT_SHARED_SECRET || '';

if (!BOT_SHARED_SECRET) {
  console.error('BOT_SHARED_SECRET is not set — refusing to start. Set it in .env first.');
  process.exit(1);
}

function requireSecret(req, res, next) {
  const provided = req.headers['x-bot-secret'];
  if (provided !== BOT_SHARED_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

app.get('/health', (req, res) => {
  res.json({ ok: true, whatsappReady: isBaileysReady() });
});

app.get('/pair/status', (req, res) => {
  initBot().catch(() => {});
  res.json(getPairingStatus());
});

app.post('/pair/code', async (req, res) => {
  const { phone } = req.body || {};

  if (!phone) {
    return res.status(400).json({ error: 'phone is required, digits only with country code, no leading +' });
  }

  try {
    const code = await requestPairingCode(phone);
    return res.json({ ok: true, code });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/pair/reset', requireSecret, async (req, res) => {
  try {
    await resetPairing();
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.post('/send-otp', requireSecret, async (req, res) => {
  const { to, code } = req.body || {};

  if (!to || !/^\d{7,15}$/.test(String(to))) {
    return res.status(400).json({ error: 'to must be digits-only with country code, no leading +' });
  }
  if (!code || !/^\d{4,8}$/.test(String(code))) {
    return res.status(400).json({ error: 'code must be a numeric OTP code' });
  }

  try {
    await sendOtpText({ to: String(to), code: String(code) });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[send-otp] failed:', err);
    return res.status(502).json({ error: 'Failed to send WhatsApp message', detail: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`NEXSHOP BOT listening on port ${PORT}`);
  console.log(`Pair via QR:  http://localhost:${PORT}/pair-qr.html`);
  console.log(`Pair via code: http://localhost:${PORT}/pair-code.html`);

  initBot().catch((err) => console.error('[WhatsApp/Baileys] Initial connect failed:', err));
  ensureConnected().catch(() => {});
});
