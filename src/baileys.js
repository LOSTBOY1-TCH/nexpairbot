import { makeWASocket, useMultiFileAuthState, DisconnectReason } from '@whiskeysockets/baileys';
import qrcodeTerminal from 'qrcode-terminal';
import P from 'pino';
const SESSION_DIR = process.env.WHATSAPP_SESSION_DIR || './baileys_auth';
const OTP_EXPIRY_MINUTES = Number(process.env.OTP_EXPIRY_MINUTES) || 10;
let sock = null;
let connecting = null;
let isReady = false;
async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  sock = makeWASocket({
    auth: state,
    logger: P({ level: 'silent' }),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    shouldSyncHistoryMessage: () => false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n[NEXQR SCAN:\n');
      qrcodeTerminal.generate(qr, { small: true });
    }

    if (connection === 'open') {
      isReady = true;
      console.log('[NEXOTP] Linked and connected.');
    }

    if (connection === 'close') {
      isReady = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      console.warn(`[WhatsApp/Baileys] Connection closed (loggedOut=${loggedOut}).`);
      if (loggedOut) {
        console.error('[WhatsApp/Baileys] Logged out — delete the session folder and restart to re-link.');
      } else {
        connecting = null;
        ensureConnected().catch((err) => console.error('[WhatsApp/Baileys] Reconnect failed:', err));
      }
    }
  });

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('WhatsApp/Baileys connection timed out')), 60_000);
    sock.ev.on('connection.update', (update) => {
      if (update.connection === 'open') {
        clearTimeout(timeout);
        resolve(sock);
      }
    });
  });
}

export function ensureConnected() {
  if (isReady && sock) return Promise.resolve(sock);
  if (!connecting) connecting = connect();
  return connecting;
}

export function isBaileysReady() {
  return isReady;
}

export async function sendOtpText({ to, code }) {
  const client = await ensureConnected();
  const jid = `${to}@s.whatsapp.net`;
  const text = `Your NEXSHOP verification code is *${code}*. It expires in ${OTP_EXPIRY_MINUTES} minutes.\n\nTap and hold the code to copy it. Don't share it with anyone.`;
  await client.sendMessage(jid, { text });
}
