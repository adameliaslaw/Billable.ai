'use strict';
// Turn the raw event ledger into billable time entries.
//
// A "task" runs from a user prompt until the assistant stops (or the next
// prompt begins). Each task becomes one time entry, like a line on a
// timesheet: date, client/matter, narrative, hours, amount.

const { roundHours, activeSeconds, narrative, activityCode, truncate } = require('./billing');
const { matterFor } = require('./store');

function buildEntries(events, config) {
  // Group events by Claude session, then split each session into tasks.
  const sessions = new Map();
  const manual = [];
  for (const ev of events) {
    if (ev.type === 'manual') {
      manual.push(ev);
      continue;
    }
    const key = ev.session || 'unknown';
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key).push(ev);
  }

  const entries = [];
  for (const [session, evs] of sessions) {
    let task = null;
    const flush = () => {
      if (task && task.timestamps.length) entries.push(finishTask(task, config));
      task = null;
    };
    for (const ev of evs) {
      if (ev.type === 'prompt') {
        flush();
        task = newTask(session, ev);
      } else {
        if (!task) task = newTask(session, ev); // tool events without a seen prompt
        task.timestamps.push(ev.ts);
        if (ev.type === 'tool' && ev.tool) task.tools.push(ev.tool);
        if (ev.cwd && !task.cwd) task.cwd = ev.cwd;
        if (ev.type === 'stop') flush();
      }
    }
    flush();
  }

  for (const ev of manual) {
    const m = {
      date: (ev.ts || '').slice(0, 10),
      ts: ev.ts,
      session: 'manual',
      client: ev.client || config.defaultClient,
      matter: ev.matter || config.defaultMatter,
      code: ev.code || 'A111',
      description: ev.description || 'Attended to matter.',
      steps: 0,
      hours: roundHours((ev.minutes || 0) * 60, config.incrementHours, config.minimumHours),
      manual: true,
    };
    m.amount = round2(m.hours * (config.rate || 0));
    entries.push(m);
  }

  entries.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  return entries;
}

function newTask(session, ev) {
  return {
    session,
    subject: ev.type === 'prompt' ? ev.detail : '',
    cwd: ev.cwd || '',
    timestamps: [ev.ts],
    tools: [],
  };
}

function finishTask(task, config) {
  const seconds = activeSeconds(task.timestamps, config.idleCapMinutes);
  const hours = roundHours(seconds, config.incrementHours, config.minimumHours);
  const { client, matter } = matterFor(config, task.cwd);
  const entry = {
    date: task.timestamps[0].slice(0, 10),
    ts: task.timestamps[0],
    session: task.session,
    client,
    matter,
    code: activityCode(task),
    description: narrative(task),
    steps: task.tools.length,
    seconds: Math.round(seconds),
    hours,
    manual: false,
  };
  entry.amount = round2(hours * (config.rate || 0));
  return entry;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function filterEntries(entries, { from, to, client, matter } = {}) {
  return entries.filter((e) => {
    if (from && e.date < from) return false;
    if (to && e.date > to) return false;
    if (client && e.client.toLowerCase() !== client.toLowerCase()) return false;
    if (matter && e.matter.toLowerCase() !== matter.toLowerCase()) return false;
    return true;
  });
}

function totals(entries) {
  let hours = 0;
  let amount = 0;
  let steps = 0;
  for (const e of entries) {
    hours += e.hours;
    amount += e.amount;
    steps += e.steps;
  }
  return { hours: Number(hours.toFixed(2)), amount: round2(amount), steps, count: entries.length };
}

module.exports = { buildEntries, filterEntries, totals, truncate };
