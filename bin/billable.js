#!/usr/bin/env node
'use strict';
// Matterproof — an evidence-grade ledger of AI work, kept like a timesheet.

const fs = require('fs');
const store = require('../src/store');
const { buildEntries, filterEntries, totals } = require('../src/entries');
const { textReport, csvReport, htmlInvoice, money } = require('../src/report');
const { ledesExport } = require('../src/ledes');
const { installHooks, eventFromHookPayload, settingsPath } = require('../src/hooks');

const USAGE = `Matterproof — proof of work for every matter

Usage: billable <command> [options]

Commands:
  init [--global]              Install Claude Code hooks (project or user settings)
                               and create the config file
  serve [--port 4321]          Open the review dashboard (local only) with
                               entry review, write-offs, and exports
  log                          (used by hooks) read a hook payload from stdin
                               and record it in the ledger
  add --minutes N --desc TEXT  Record a manual entry (e.g. Claude chat / Cowork work)
      [--client C] [--matter M] [--code A111] [--date YYYY-MM-DD]
  import <conversations.json>  Import sittings from a claude.ai data export
      [--client C] [--matter M] [--code A111]
  status                       Today's billable summary
  report [--from D] [--to D] [--client C] [--matter M]
         [--format text|csv|html|ledes] [--out FILE]
  config [key value]           Show config, or set a value (rate, aiCostPerHour,
                               timekeeper, firmName, firmId, capturePrompts,
                               incrementHours, minimumHours, idleCapMinutes, ...)
  matter <dir> <client> <matter>   Bill work done in <dir> to a client/matter

Data lives in ${store.homeDir()} (override with BILLABLE_HOME) and never
leaves this machine. See PRIVACY.md and ETHICS.md.`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  const config = store.readConfig();

  switch (command) {
    case 'init': {
      const file = settingsPath({ global: !!args.global });
      const added = installHooks(file);
      if (!fs.existsSync(store.configPath())) store.writeConfig(config);
      console.log(
        added.length
          ? `Installed hooks (${added.join(', ')}) in ${file}`
          : `Hooks already installed in ${file}`
      );
      console.log(`Config: ${store.configPath()}`);
      console.log(`Ledger: ${store.ledgerPath()}`);
      console.log('Set your rate with: billable config rate 250');
      return;
    }

    case 'log': {
      const raw = await readStdin();
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        return; // never break a Claude session over a malformed payload
      }
      const event = eventFromHookPayload(payload);
      if (event) {
        // Privacy mode: keep prompt text out of the ledger entirely.
        if (config.capturePrompts === false && event.type === 'prompt') event.detail = '';
        store.appendEvent(event);
      }
      return;
    }

    case 'serve': {
      const { serve } = require('../src/server');
      const port = Number(args.port) || 4321;
      await serve({ port });
      console.log(`Matterproof dashboard: http://127.0.0.1:${port}`);
      console.log('Local only — the ledger never leaves this machine. Ctrl+C to stop.');
      return new Promise(() => {}); // keep the server alive
    }

    case 'import': {
      const [file] = args._;
      if (!file) {
        console.error('Usage: billable import <conversations.json> [--client C] [--matter M] [--code A111]');
        process.exitCode = 1;
        return;
      }
      const { parseClaudeExport, dedupe } = require('../src/importers');
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const parsed = parseClaudeExport(
        data,
        { client: args.client, matter: args.matter, code: args.code },
        config
      );
      const fresh = dedupe(parsed, store.readEvents());
      for (const ev of fresh) store.appendEvent(ev);
      const minutes = fresh.reduce((s, e) => s + e.minutes, 0);
      console.log(`Imported ${fresh.length} sittings (${minutes} min) from ${file}` +
        (parsed.length !== fresh.length ? `; skipped ${parsed.length - fresh.length} already imported` : ''));
      console.log('Review the entries before billing: billable serve');
      return;
    }

    case 'add': {
      const minutes = Number(args.minutes);
      const description = args.desc || args.description;
      if (!(minutes > 0) || !description) {
        console.error('Usage: billable add --minutes N --desc "What was done" [--client C] [--matter M]');
        process.exitCode = 1;
        return;
      }
      const date = args.date || today();
      store.appendEvent({
        ts: `${date}T12:00:00.000Z`,
        type: 'manual',
        minutes,
        description,
        client: args.client,
        matter: args.matter,
        code: args.code,
      });
      console.log(`Recorded ${minutes} min: ${description}`);
      return;
    }

    case 'status': {
      const entries = filterEntries(buildEntries(store.readEvents(), config, store.readOverrides()), {
        from: today(),
        to: today(),
      });
      const t = totals(entries);
      console.log(`Today: ${t.count} entries · ${t.steps} steps · ${t.hours.toFixed(1)} hours` +
        ((config.rate || 0) > 0 ? ` · ${money(t.amount, config.currency)}` : '') +
        (t.unreviewed ? ` · ${t.unreviewed} awaiting review (billable serve)` : ''));
      return;
    }

    case 'report': {
      const entries = filterEntries(buildEntries(store.readEvents(), config, store.readOverrides()), {
        from: args.from,
        to: args.to,
        client: args.client,
        matter: args.matter,
      });
      const format = args.format || 'text';
      let output;
      if (format === 'csv') {
        output = csvReport(entries, config);
      } else if (format === 'ledes') {
        output = ledesExport(entries, config, {
          from: args.from,
          to: args.to,
          invoiceNumber: args['invoice-number'],
        });
      } else if (format === 'html') {
        output = htmlInvoice(entries, config, {
          title: args.title,
          from: args.from,
          to: args.to,
        });
      } else {
        const period = args.from || args.to ? ` (${args.from || 'start'} to ${args.to || 'present'})` : '';
        output = textReport(entries, config, `Matterproof Timesheet${period}`);
      }
      if (args.out) {
        fs.writeFileSync(args.out, output);
        console.log(`Wrote ${args.out}`);
      } else {
        console.log(output);
      }
      return;
    }

    case 'config': {
      const [key, value] = args._;
      if (!key) {
        console.log(JSON.stringify(config, null, 2));
        return;
      }
      if (value === undefined) {
        console.log(JSON.stringify(config[key], null, 2));
        return;
      }
      const numeric = ['rate', 'aiCostPerHour', 'incrementHours', 'minimumHours', 'idleCapMinutes'];
      const boolean = ['capturePrompts'];
      config[key] = numeric.includes(key)
        ? Number(value)
        : boolean.includes(key)
          ? value !== 'false'
          : value;
      store.writeConfig(config);
      console.log(`${key} = ${JSON.stringify(config[key])}`);
      return;
    }

    case 'matter': {
      const [dir, client, matter] = args._;
      if (!dir || !client) {
        console.error('Usage: billable matter <dir> <client> [matter]');
        process.exitCode = 1;
        return;
      }
      const resolved = require('path').resolve(dir);
      config.projects = config.projects || {};
      config.projects[resolved] = { client, matter: matter || client };
      store.writeConfig(config);
      console.log(`Work in ${resolved} bills to ${client} / ${matter || client}`);
      return;
    }

    default:
      console.log(USAGE);
      if (command && command !== 'help' && command !== '--help') process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
