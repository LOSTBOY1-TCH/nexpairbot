import fs from 'fs';
import * as baileysNs from '@whiskeysockets/baileys';
import P from 'pino';
import QRCode from 'qrcode';
import { handleParticipantsUpdate, handleCommand } from './welcome.js';
import { optOut, optIn } from './optout.js';

const candidates = [baileysNs, baileysNs.default, baileysNs.default?.default].filter(Boolean);
const pick = (key) => {
  for (const c of candidates) if (c[key] !== undefined) return c[key];
  return undefined;
};

const makeWASocket =
  pick('makeWASocket') ||
  (typeof baileysNs.default === 'function' ? baileysNs.default : undefined) ||
  (typeof baileysNs.default?.default === 'function' ? baileysNs.default.default : undefined);
const useMultiFileAuthState = pick('useMultiFileAuthState');
const DisconnectReason = pick('DisconnectReason');
const fetchLatestBaileysVersion = pick('fetchLatestBaileysVersion');
const fetchLatestWaWebVersion = pick('fetchLatestWaWebVersion');
const Browsers = pick('Browsers');

if (typeof useMultiFileAuthState !== 'function' || typeof makeWASocket !== 'function') {
  throw new Error('Baileys exports not found, run: npm i @whiskeysockets/baileys@6.7.9 --save-exact');
}

const SESSION_DIR = process.env.WHATSAPP_SESSION_DIR || './baileys_auth';
const OTP_EXPIRY_MINUTES = Number(process.env.OTP_EXPIRY_MINUTES) || 10;
const OWNER_NUMBER = String(process.env.OWNER_NUMBER || '').replace(/[^\d]/g, '');

let sock = null;
let authState = null;
let latestQr = null;
let latestQrImage = null;
let isReady = false;
let initPromise = null;
let openWaiters = [];
let reconnectTimer = null;
let reconnectAttempts = 0;
let socketReadyForPairing = null;
let startedAt = 0;
let cachedVersion = null;
let cachedVersionAt = 0;

async function resolveVersion() {
  if (cachedVersion && Date.now() - cachedVersionAt < 10 * 60 * 1000) return cachedVersion;
  for (const fn of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    if (typeof fn !== 'function') continue;
    try {
      const r = await fn();
      if (Array.isArray(r?.version) && r.isLatest !== false) {
        cachedVersion = r.version;
        cachedVersionAt = Date.now();
        return cachedVersion;
      }
    } catch {}
  }
  return null;
}

function resolveOpenWaiters() {
  openWaiters.forEach((w) => w.resolve(sock));
  openWaiters = [];
}

function rejectOpenWaiters(err) {
  openWaiters.forEach((w) => w.reject(err));
  openWaiters = [];
}

function wipeSession() {
  try {
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
  } catch {}
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectAttempts += 1;
  const delay = Math.min(1500 * reconnectAttempts, 15000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    initBot().catch(() => {});
  }, delay);
}

function teardownSocket() {
  const old = sock;
  sock = null;
  initPromise = null;
  socketReadyForPairing = null;
  latestQr = null;
  latestQrImage = null;
  isReady = false;
  if (old) {
    try {
      old.ev.removeAllListeners();
      old.ws?.close();
    } catch {}
  }
}

function dmText(msg) {
  const m = msg.message;
  if (!m) return '';
  return (m.conversation || m.extendedTextMessage?.text || '').trim();
}

async function handleOptOut(socket, msg) {
  if (msg.key.fromMe) return;
  const jid = msg.key.remoteJid || '';
  if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return;
  const text = dmText(msg);
  const stop = /^(stop|unsubscribe|opt[\s-]?out)$/i.test(text);
  const start = /^(start|subscribe|opt[\s-]?in)$/i.test(text);
  if (!stop && !start) return;
  const real = msg.key.remoteJidAlt || msg.key.senderPn || jid;
  const number = real.split('@')[0].split(':')[0];
  if (stop) {
    optOut(number);
    await socket.sendMessage(jid, { text: "You've been unsubscribed from NexShop WhatsApp updates. Reply START anytime to subscribe again." });
  } else {
    optIn(number);
    await socket.sendMessage(jid, { text: "You're subscribed to NexShop WhatsApp updates again. Reply STOP anytime to unsubscribe." });
  }
}

async function createSocket() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
  authState = state;

  const version = await resolveVersion();
  console.log('[baileys] using version:', version ? version.join('.') : 'bundled default');

  startedAt = Math.floor(Date.now() / 1000);

  const socketConfig = {
    auth: state,
    browser: Browsers.ubuntu('Chrome'),
    logger: P({ level: 'silent' }),
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    shouldSyncHistoryMessage: () => false,
    connectTimeoutMs: 60_000,
    keepAliveIntervalMs: 25_000,
    retryRequestDelayMs: 500,
  };
  if (version) socketConfig.version = version;

  const socket = makeWASocket(socketConfig);
  sock = socket;

  let markReady;
  socketReadyForPairing = new Promise((r) => (markReady = r));

  socket.ev.on('creds.update', saveCreds);

  socket.ev.on('connection.update', (update) => {
    if (socket !== sock) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      latestQr = qr;
      latestQrImage = null;
      QRCode.toDataURL(qr, { width: 520, margin: 2, errorCorrectionLevel: 'L' })
        .then((url) => {
          if (latestQr === qr) latestQrImage = url;
        })
        .catch((err) => console.error('[qr] render failed:', err.message));
      markReady();
    }

    if (connection === 'open') {
      console.log('[baileys] connected');
      isReady = true;
      latestQr = null;
      latestQrImage = null;
      reconnectAttempts = 0;
      markReady();
      resolveOpenWaiters();
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      console.log('[baileys] closed, status:', statusCode, lastDisconnect?.error?.message || '');
      const loggedOut =
        statusCode === DisconnectReason.loggedOut ||
        statusCode === DisconnectReason.badSession ||
        statusCode === 403;

      teardownSocket();

      if (loggedOut) {
        rejectOpenWaiters(new Error('Logged out — pair again to relink'));
        wipeSession();
        reconnectAttempts = 0;
        setTimeout(() => initBot().catch(() => {}), 1000);
      } else {
        rejectOpenWaiters(new Error('Connection closed, reconnecting'));
        const instant = statusCode === DisconnectReason.restartRequired;
        if (instant) {
          setTimeout(() => initBot().catch(() => {}), 300);
        } else {
          scheduleReconnect();
        }
      }
    }
  });

  socket.ev.on('group-participants.update', (update) => {
    handleParticipantsUpdate(socket, update).catch((err) =>
      console.error('[welcome] handler error:', err.message)
    );
  });

  socket.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify' && type !== 'append') return;
    for (const msg of messages) {
      const ts = Number(msg.messageTimestamp?.low ?? msg.messageTimestamp ?? 0);
      if (ts && ts < startedAt - 30) continue;
      handleOptOut(socket, msg).catch(() => {});
      handleCommand(socket, msg, OWNER_NUMBER).catch((err) =>
        console.error('[command] handler error:', err.message)
      );
    }
  });

  return socket;
}

export function initBot() {
  if (!initPromise) {
    initPromise = createSocket().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export function ensureConnected() {
  if (isReady && sock) return Promise.resolve(sock);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      openWaiters = openWaiters.filter((w) => w.resolve !== wrapped.resolve);
      reject(new Error('WhatsApp/Baileys connection timed out'));
    }, 60_000);

    const wrapped = {
      resolve: (s) => {
        clearTimeout(timeout);
        resolve(s);
      },
      reject: (err) => {
        clearTimeout(timeout);
        reject(err);
      },
    };
    openWaiters.push(wrapped);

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
  return { ready: isReady, qr: latestQr, qrImage: latestQrImage };
}

export async function resetPairing() {
  teardownSocket();
  rejectOpenWaiters(new Error('Session reset'));
  wipeSession();
  reconnectAttempts = 0;
  await initBot();
}

export async function requestPairingCode(rawPhone) {
  const phone = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!phone || phone.length < 7) {
    throw new Error('phone must be digits only with country code, no leading +');
  }

  if (isReady) throw new Error('Already linked to WhatsApp');

  if (!sock) await initBot();

  if (authState?.creds?.registered) {
    await resetPairing();
  }

  await Promise.race([
    socketReadyForPairing,
    new Promise((r) => setTimeout(r, 25_000)),
  ]);

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!sock) break;
    try {
      const raw = await sock.requestPairingCode(phone);
      return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
    } catch (err) {
      lastErr = err;
      console.error('[pair] requestPairingCode failed:', err.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  await resetPairing().catch(() => {});
  throw new Error(lastErr ? 'Could not get a pairing code, try again' : 'Socket not ready, try again in a few seconds');
}

export async function sendText({ to, text }) {
  const client = await ensureConnected();
  const plain = `${String(to).replace(/[^\d]/g, '')}@s.whatsapp.net`;
  let jid = plain;
  try {
    const [found] = await client.onWhatsApp(plain);
    if (found && found.exists === false) return { notOnWhatsapp: true };
    if (found?.jid) jid = found.jid;
  } catch {}
  await client.sendMessage(jid, { text });
  return { ok: true };
}

export async function sendOtpText({ to, code }) {
  const client = await ensureConnected();
  const jid = `${to}@s.whatsapp.net`;
  const text = `Your NEXSHOP verification code is *${code}*. It expires in ${OTP_EXPIRY_MINUTES} minutes.\n\nTap and hold the code to copy it. Don't share it with anyone.`;
  await client.sendMessage(jid, { text });
}
