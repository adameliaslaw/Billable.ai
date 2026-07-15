'use strict';
// Zero-dependency test runner: node test/run.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.BILLABLE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'billable-test-'));

const { roundHours, activeSeconds, narrative, classifyTool } = require('../src/billing');
const { buildEntries, filterEntries, totals } = require('../src/entries');
const { eventFromHookPayload, installHooks } = require('../src/hooks');
const store = require('../src/store');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
  } catch (err) {
    console.error(`  FAIL - ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

test('rounds up to 6-minute increments with a minimum', () => {
  assert.strictEqual(roundHours(30, 0.1, 0.1), 0.1); // 30s -> minimum 0.1
  assert.strictEqual(roundHours(360, 0.1, 0.1), 0.1); // exactly 6 min
  assert.strictEqual(roundHours(361, 0.1, 0.1), 0.2); // just over -> round up
  assert.strictEqual(roundHours(3600, 0.1, 0.1), 1.0);
  assert.strictEqual(roundHours(0, 0.1, 0.2), 0.2); // custom minimum
  assert.strictEqual(roundHours(900, 0.25, 0.25), 0.25); // quarter-hour billing
});

test('caps idle gaps between steps', () => {
  const t0 = new Date('2026-07-15T10:00:00Z');
  const ts = [0, 60, 120, 3600 + 120].map((s) => new Date(t0.getTime() + s * 1000).toISOString());
  // gaps: 60s + 60s + 3480s(capped at 300s) = 420s
  assert.strictEqual(activeSeconds(ts, 5), 420);
});

test('classifies tools into UTBMS activity codes', () => {
  assert.strictEqual(classifyTool('Read').code, 'A104');
  assert.strictEqual(classifyTool('Edit').code, 'A103');
  assert.strictEqual(classifyTool('WebSearch').code, 'A102');
  assert.strictEqual(classifyTool('Bash').code, 'A110');
  assert.strictEqual(classifyTool('SomethingNew').code, 'A111');
});

test('generates attorney-style narratives', () => {
  const text = narrative({
    tools: ['Read', 'Read', 'Edit', 'Bash'],
    subject: 'fix the login bug',
  });
  assert.match(text, /Reviewed and analyzed 2 files/);
  assert.match(text, /drafted and revised 1 document/);
  assert.match(text, /re: fix the login bug\./);
});

test('translates Claude Code hook payloads into ledger events', () => {
  const now = new Date('2026-07-15T10:00:00Z');
  const prompt = eventFromHookPayload(
    { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: '/x', prompt: 'do a thing' },
    now
  );
  assert.deepStrictEqual(prompt, {
    ts: '2026-07-15T10:00:00.000Z',
    session: 's1',
    cwd: '/x',
    type: 'prompt',
    detail: 'do a thing',
  });
  const tool = eventFromHookPayload({ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Edit' }, now);
  assert.strictEqual(tool.type, 'tool');
  assert.strictEqual(tool.tool, 'Edit');
  assert.strictEqual(eventFromHookPayload({ hook_event_name: 'PreCompact' }, now), null);
});

test('builds one entry per prompt-to-stop task', () => {
  const config = { ...store.DEFAULT_CONFIG, rate: 100 };
  const t = (min) => new Date(Date.UTC(2026, 6, 15, 10, min)).toISOString();
  const events = [
    { ts: t(0), type: 'prompt', session: 's1', detail: 'fix bug', cwd: '/proj' },
    { ts: t(1), type: 'tool', session: 's1', tool: 'Read', cwd: '/proj' },
    { ts: t(2), type: 'tool', session: 's1', tool: 'Edit', cwd: '/proj' },
    { ts: t(8), type: 'stop', session: 's1' },
    { ts: t(20), type: 'prompt', session: 's1', detail: 'add tests', cwd: '/proj' },
    { ts: t(22), type: 'tool', session: 's1', tool: 'Write', cwd: '/proj' },
    { ts: t(23), type: 'stop', session: 's1' },
  ];
  const entries = buildEntries(events, config);
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].hours, 0.2); // 8 minutes -> 0.2 hr
  assert.strictEqual(entries[0].amount, 20);
  assert.strictEqual(entries[0].steps, 2);
  assert.match(entries[0].description, /re: fix bug/);
  assert.strictEqual(entries[1].hours, 0.1); // 3 minutes -> minimum 0.1
});

test('routes work to client/matter by project directory', () => {
  const config = {
    ...store.DEFAULT_CONFIG,
    projects: { '/proj': { client: 'Acme Corp', matter: 'ACME-001' } },
  };
  const events = [
    { ts: '2026-07-15T10:00:00Z', type: 'prompt', session: 's1', detail: 'x', cwd: '/proj/sub' },
    { ts: '2026-07-15T10:01:00Z', type: 'stop', session: 's1' },
  ];
  const [entry] = buildEntries(events, config);
  assert.strictEqual(entry.client, 'Acme Corp');
  assert.strictEqual(entry.matter, 'ACME-001');
});

test('manual entries, filtering, and totals', () => {
  const config = { ...store.DEFAULT_CONFIG, rate: 200 };
  const events = [
    { ts: '2026-07-14T12:00:00Z', type: 'manual', minutes: 30, description: 'Claude chat: reviewed contract', client: 'Acme' },
    { ts: '2026-07-15T12:00:00Z', type: 'manual', minutes: 12, description: 'Cowork session', client: 'Beta' },
  ];
  const entries = buildEntries(events, config);
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].hours, 0.5);
  assert.strictEqual(entries[0].amount, 100);
  const filtered = filterEntries(entries, { from: '2026-07-15' });
  assert.strictEqual(filtered.length, 1);
  assert.strictEqual(filtered[0].client, 'Beta');
  assert.strictEqual(totals(entries).hours, 0.7);
});

test('hook install is idempotent and preserves existing settings', () => {
  const file = path.join(process.env.BILLABLE_HOME, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  const added = installHooks(file);
  assert.deepStrictEqual(added, ['UserPromptSubmit', 'PostToolUse', 'Stop']);
  const again = installHooks(file);
  assert.deepStrictEqual(again, []);
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.strictEqual(settings.model, 'opus'); // untouched
  assert.strictEqual(settings.hooks.Stop.length, 2); // existing hook kept
});

test('CLI end to end: log -> status -> report', () => {
  const bin = path.resolve(__dirname, '..', 'bin', 'billable.js');
  const env = { ...process.env };
  const run = (args, input) =>
    execFileSync('node', [bin, ...args], { env, input, encoding: 'utf8' });

  const day = new Date().toISOString().slice(0, 10);
  run(['log'], JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'cli1', prompt: 'draft a motion' }));
  run(['log'], JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'cli1', tool_name: 'Write' }));
  run(['log'], JSON.stringify({ hook_event_name: 'Stop', session_id: 'cli1' }));
  run(['add', '--minutes', '18', '--desc', 'Claude chat: legal research', '--client', 'Acme', '--date', day]);

  const status = run(['status']);
  assert.match(status, /entries/);

  const report = run(['report']);
  assert.match(report, /draft a motion/);
  assert.match(report, /legal research/);

  const csv = run(['report', '--format', 'csv']);
  assert.match(csv, /date,client,matter,activity_code/);

  const html = run(['report', '--format', 'html']);
  assert.match(html, /Statement of AI Services/);

  const malformed = run(['log'], 'not json'); // must not throw
  assert.strictEqual(malformed, '');
});

process.on('exit', () => {
  console.log(`\n${passed} tests passed${process.exitCode ? ' (with failures)' : ''}`);
});
