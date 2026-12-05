import fs from 'fs';
import path from 'path';

const STORE_FILE = process.env.WELCOME_STORE || './data/welcome.json';
const BRAND = process.env.BRAND_NAME || 'NexShop';
const SUPPORT_HOURS = process.env.SUPPORT_HOURS || 'Every day, 8:00 AM – 10:00 PM';

let store = { all: false, groups: {} };

function load() {
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    store = { all: !!parsed.all, groups: parsed.groups || {} };
  } catch {
    store = { all: false, groups: {} };
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(STORE_FILE), { recursive: true });
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    console.error('[welcome] save failed:', err.message);
  }
}

load();

function userPart(jid) {
  return String(jid || '').split('@')[0].split(':')[0];
}

export function isWelcomeOn(groupJid) {
  if (store.groups[groupJid] === false) return false;
  return store.all || store.groups[groupJid] === true;
}

export function setGroupWelcome(groupJid, value) {
  store.groups[groupJid] = value;
  save();
}

export function setAllWelcome(value) {
  store.all = value;
  store.groups = {};
  save();
}

export function buildWelcomeText({ mentions, groupName, memberCount }) {
  const tags = mentions.map((j) => `@${userPart(j)}`).join(' ');
  const plural = mentions.length > 1;
  const lines = [
    `👋 Welcome to *${groupName}*, ${tags}!`,
    '',
    `I'm *${BRAND} Support* — glad to have ${plural ? 'you all' : 'you'} here${memberCount ? ` (you're among ${memberCount} members)` : ''}.`,
    '',
    `*${BRAND}* helps you build your own online store, list your products and receive orders on WhatsApp — all in one place.`,
    '',
    '*What we can help with*',
    '🏪 Store setup — creating your store, themes, products and delivery settings',
    '🧾 Orders & payments — Paystack, manual payments and cash on delivery',
    '💎 Plans & billing — Free, Starter, Pro and Business, upgrades and renewals',
    '🌐 Custom domain & Nex AI — setup and troubleshooting (Pro)',
    '🔐 Account — sign-in, verification codes (OTP) and security',
    '🐞 Bug reports — something not working? Tell us what happened',
    '',
    '*Quick tips*',
    '• Share your store name and a short description of the issue — it helps us respond faster.',
    '• We will never ask for your OTP, PIN or password. Keep them private.',
    '• Keep the group friendly and on topic.',
    '',
    `🕒 Support hours: ${SUPPORT_HOURS}`,
    `Need help? Message here and the ${BRAND} team will take care of you. 💚`,
  ];
  return lines.join('\n');
}

export async function handleParticipantsUpdate(sock, update) {
  const { id, action, participants } = update;
  if (action !== 'add' || !id?.endsWith('@g.us')) return;
  if (!isWelcomeOn(id)) return;

  const selfUser = userPart(sock.user?.id);
  const joined = (participants || [])
    .map((p) => (typeof p === 'string' ? p : p?.id))
    .filter(Boolean)
    .filter((p) => userPart(p) !== selfUser);
  if (!joined.length) return;

  let groupName = 'the group';
  let memberCount = 0;
  try {
    const meta = await sock.groupMetadata(id);
    groupName = meta.subject || groupName;
    memberCount = meta.participants?.length || 0;
  } catch {}

  const text = buildWelcomeText({ mentions: joined, groupName, memberCount });
  try {
    await sock.sendMessage(id, { text, mentions: joined });
  } catch (err) {
    console.error('[welcome] send failed:', err.message);
  }
}

function extractText(msg) {
  const m = msg.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.ephemeralMessage?.message?.conversation ||
    m.ephemeralMessage?.message?.extendedTextMessage?.text ||
    ''
  ).trim();
}

export async function handleCommand(sock, msg, ownerNumber) {
  if (!msg?.message || !msg.key?.remoteJid) return;
  const text = extractText(msg);
  if (!/^[.!/]welcome(\s|$)/i.test(text)) return;

  const chat = msg.key.remoteJid;
  const sender = msg.key.fromMe ? userPart(sock.user?.id) : userPart(msg.key.participant || chat);
  const isOwner = msg.key.fromMe || (ownerNumber && sender === ownerNumber);
  if (!isOwner) return;

  const args = text.split(/\s+/).slice(1).map((a) => a.toLowerCase());
  const isGroup = chat.endsWith('@g.us');
  const reply = (t) => sock.sendMessage(chat, { text: t }, { quoted: msg });

  const word = args.find((a) => ['on', 'off', 'status', 'preview'].includes(a));
  const wantsAll = args.includes('all');

  if (word === 'preview') {
    const preview = buildWelcomeText({ mentions: [`${sender}@s.whatsapp.net`], groupName: 'This Group', memberCount: 0 });
    return sock.sendMessage(chat, { text: preview, mentions: [`${sender}@s.whatsapp.net`] }, { quoted: msg });
  }

  if (word === 'status') {
    const globalState = store.all ? 'ON for all groups' : 'OFF globally';
    const here = isGroup ? `\nThis group: ${isWelcomeOn(chat) ? 'ON' : 'OFF'}` : '';
    return reply(`Welcome status: ${globalState}${here}`);
  }

  if (wantsAll) {
    const value = word ? word === 'on' : !store.all;
    setAllWelcome(value);
    return reply(`Welcome messages are now *${value ? 'ON' : 'OFF'}* for all groups.`);
  }

  if (!isGroup) {
    return reply('Use *.welcome on* or *.welcome off* inside a group, or *.welcome on all* / *.welcome off all* for every group.');
  }

  const value = word ? word === 'on' : !isWelcomeOn(chat);
  setGroupWelcome(chat, value);
  return reply(`Welcome messages are now *${value ? 'ON' : 'OFF'}* for this group.`);
}
