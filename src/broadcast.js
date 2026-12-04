import crypto from 'crypto';
import { sendText } from './baileys.js';
import { isOptedOut } from './optout.js';

const MIN_DELAY = Number(process.env.BROADCAST_MIN_DELAY_MS) || 4000;
const MAX_DELAY = Number(process.env.BROADCAST_MAX_DELAY_MS) || 9000;
const BATCH_SIZE = Number(process.env.BROADCAST_BATCH_SIZE) || 25;
const BATCH_PAUSE_MIN = Number(process.env.BROADCAST_BATCH_PAUSE_MIN_MS) || 30000;
const BATCH_PAUSE_MAX = Number(process.env.BROADCAST_BATCH_PAUSE_MAX_MS) || 60000;
const FOOTER = process.env.BROADCAST_FOOTER || '\n\n_Reply STOP to stop receiving updates._';
const MAX_JOBS_KEPT = 20;

const jobs = new Map();
const queue = [];
let running = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (min, max) => Math.floor(min + Math.random() * (max - min));

function normalize(list) {
  const out = new Set();
  for (const raw of list || []) {
    const n = String(raw || '').replace(/[^\d]/g, '');
    if (n.length >= 7 && n.length <= 15) out.add(n);
  }
  return [...out];
}

function trimJobs() {
  if (jobs.size <= MAX_JOBS_KEPT) return;
  const oldest = [...jobs.keys()].slice(0, jobs.size - MAX_JOBS_KEPT);
  oldest.forEach((k) => jobs.delete(k));
}

async function runJob(job) {
  job.state = 'running';
  job.startedAt = Date.now();
  let sinceBreak = 0;

  for (const number of job.numbers) {
    if (job.cancelled) break;

    if (isOptedOut(number)) {
      job.skipped += 1;
      continue;
    }

    try {
      const result = await sendText({ to: number, text: `${job.text}${job.footer ? FOOTER : ''}` });
      if (result?.notOnWhatsapp) job.notOnWhatsapp += 1;
      else job.sent += 1;
    } catch (err) {
      job.failed += 1;
      job.lastError = err.message;
    }

    sinceBreak += 1;
    if (sinceBreak >= BATCH_SIZE) {
      sinceBreak = 0;
      await sleep(rand(BATCH_PAUSE_MIN, BATCH_PAUSE_MAX));
    } else {
      await sleep(rand(MIN_DELAY, MAX_DELAY));
    }
  }

  job.state = job.cancelled ? 'cancelled' : 'done';
  job.finishedAt = Date.now();
}

async function drain() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      await runJob(job);
    } catch (err) {
      job.state = 'error';
      job.lastError = err.message;
    }
  }
  running = false;
}

export function startBroadcast({ numbers, text, footer = true }) {
  const list = normalize(numbers);
  if (!list.length) throw new Error('no valid numbers');
  const body = String(text || '').trim();
  if (!body) throw new Error('text is required');

  const job = {
    id: crypto.randomUUID(),
    state: 'queued',
    total: list.length,
    sent: 0,
    failed: 0,
    skipped: 0,
    notOnWhatsapp: 0,
    lastError: null,
    createdAt: Date.now(),
    numbers: list,
    text: body,
    footer,
    cancelled: false,
  };

  jobs.set(job.id, job);
  trimJobs();
  queue.push(job);
  drain();
  return publicJob(job);
}

function publicJob(job) {
  const { numbers, text, ...rest } = job;
  return rest;
}

export function getBroadcast(id) {
  const job = jobs.get(id);
  return job ? publicJob(job) : null;
}

export function cancelBroadcast(id) {
  const job = jobs.get(id);
  if (!job) return null;
  job.cancelled = true;
  return publicJob(job);
}
