import { makeWASocket, useMultiFileAuthState, DisconnectReason } from '@whiskeysockets/baileys';
import P from 'pino';

const SESSION_DIR = process.env.WHATSAPP_SESSION_DIR || './baileys_auth';
const OTP_EXPIRY_MINUTES = Number(process.env.OTP_EXPIRY_MINUTES) || 10;

let sock = null;
let authState = null;
let saveCreds = null;
let latestQr = null;
let isReady = false;
let initPromise = null;
let openWaiters = [];

function resolveOpenWaiters() {
  openWaiters.forEach((w) => w.resolve(sock));
  openWaiters = [];
}

function rejectOpenWaiters(err) {
  openWaiters.forEach((w) => w.reject(err));
  openWaiters = [];
}

async function createSocket() {
  const { state, saveCreds: persist } = await useMultiFileAuthState(SESSION_DIR);
  authState = state;
  saveCreds = persist;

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
      latestQr = qr;
    }

    if (connection === 'open') {
      isReady = true;
      latestQr = null;
      resolveOpenWaiters();
    }

    if (connection === 'close') {
      isReady = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;

      if (loggedOut) {
        latestQr = null;
        rejectOpenWaiters(new Error('Logged out — pair again to relink'));
        sock = null;
        initPromise = null;
      } else {
        rejectOpenWaiters(new Error('Connection closed, reconnecting'));
        sock = null;
        initPromise = null;
        initBot().catch(() => {});
      }
    }
  });

  return sock;
}

export function initBot() {
  if (!initPromise) initPromise = createSocket();
  return initPromise;
}

export function ensureConnected() {
  if (isReady && sock) return Promise.resolve(sock);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      openWaiters = openWaiters.filter((w) => w.resolve !== resolve);
      reject(new Error('WhatsApp/Baileys connection timed out'));
    }, 60_000);

    openWaiters.push({
      resolve: (s) => {
        clearTimeout(timeout);
        resolve(s);
      },
      reject: (err) => {
        clearTimeout(timeout);
        reject(err);
      },
    });

    initBot().catch((err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

export function isBaileysReady() {
  return isReady;
}

export function getPairingStatus() {
  return { ready: isReady, qr: latestQr };
}

export async function requestPairingCode(rawPhone) {
  const phone = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!phone || phone.length < 7) {
    throw new Error('phone must be digits only with country code, no leading +');
  }

  if (!sock) await initBot();
  if (isReady) throw new Error('Already linked to WhatsApp');
  if (authState?.creds?.registered) throw new Error('Already registered — delete the session folder to re-pair');

  const code = await sock.requestPairingCode(phone);
  return code;
}

export async function sendOtpText({ to, code }) {
  const client = await ensureConnected();
  const jid = `${to}@s.whatsapp.net`;
  const text = `Your NEXSHOP verification code is *${code}*. It expires in ${OTP_EXPIRY_MINUTES} minutes.\n\nTap and hold the code to copy it. Don't share it with anyone.`;
  await client.sendMessage(jid, { text });
}
