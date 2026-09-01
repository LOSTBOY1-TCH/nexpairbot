import 'dotenv/config';
import express from 'express';
import { ensureConnected, isBaileysReady, sendOtpText } from './baileys.js';

const app = express();
app.use(express.json());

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
 
  ensureConnected().catch((err) => console.error('[WhatsApp/Baileys] Initial connect failed:', err));
});
