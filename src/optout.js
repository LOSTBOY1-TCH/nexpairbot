import fs from 'fs';
import path from 'path';

const FILE = process.env.OPTOUT_STORE || './data/optout.json';

let set = new Set();

try {
  const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  set = new Set(Array.isArray(parsed) ? parsed : []);
} catch {
  set = new Set();
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify([...set]));
  } catch (err) {
    console.error('[optout] save failed:', err.message);
  }
}

function clean(num) {
  return String(num || '').replace(/[^\d]/g, '');
}

export function isOptedOut(num) {
  return set.has(clean(num));
}

export function optOut(num) {
  const n = clean(num);
  if (!n) return;
  set.add(n);
  persist();
}

export function optIn(num) {
  const n = clean(num);
  if (!n) return;
  set.delete(n);
  persist();
}
