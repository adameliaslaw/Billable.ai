'use strict';
// Matterproof local dashboard + capture API. Zero dependencies, binds to
// 127.0.0.1 only: the ledger, and any client-confidential text in it, never
// leaves the machine.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const store = require('./store');
const { buildEntries, filterEntries, totals } = require('./entries');
const { textReport, csvReport, htmlInvoice } = require('./report');
const { ledesExport } = require('./ledes');
const { eventFromHookPayload } = require('./hooks');

// sendgridApiKey is deliberately NOT exposed through the config API —
// it stays CLI/file-only so no local page can read it.
const CONFIG_KEYS = [
  'timekeeper', 'timekeeperId', 'timekeeperClass', 'firmName', 'firmId',
  'firmEmail', 'firmPhone', 'lawpayPageUrl',
  'rate', 'aiCostPerHour', 'currency', 'incrementHours', 'minimumHours',
  'idleCapMinutes', 'capturePrompts', 'defaultClient', 'defaultMatter',
];
const NUMERIC_KEYS = ['rate', 'aiCostPerHour', 'incrementHours', 'minimumHours', 'idleCapMinutes'];

function loadEntries(query) {
  const config = store.readConfig();
  const entries = filterEntries(buildEntries(store.readEvents(), config, store.readOverrides()), {
    from: query.get('from') || undefined,
    to: query.get('to') || undefined,
    client: query.get('client') || undefined,
    matter: query.get('matter') || undefined,
  });
  return { config, entries };
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > limit) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type + '; charset=utf-8' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function createServer() {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = `${req.method} ${url.pathname}`;

      if (route === 'GET /') {
        return send(res, 200, fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8'), 'text/html');
      }

      if (route === 'GET /api/entries') {
        const { config, entries } = loadEntries(url.searchParams);
        return send(res, 200, {
          entries,
          totals: totals(entries),
          clients: [...new Set(entries.map((e) => e.client))].sort(),
          config: {
            rate: config.rate,
            currency: config.currency,
            aiCostPerHour: config.aiCostPerHour,
            firmName: config.firmName,
          },
        });
      }

      if (route === 'POST /api/override') {
        const { id, ...patch } = JSON.parse(await readBody(req));
        if (!id) return send(res, 400, { error: 'id required' });
        const allowed = {};
        for (const k of ['reviewed', 'writeOff', 'hours', 'description', 'client', 'matter', 'code']) {
          if (k in patch) allowed[k] = patch[k];
        }
        return send(res, 200, { id, override: store.writeOverride(id, allowed) });
      }

      if (route === 'POST /api/log') {
        // Generic capture endpoint: accepts a Claude Code hook payload or a
        // pre-shaped manual/ledger event. Future browser extensions and
        // integrations post here.
        const payload = JSON.parse(await readBody(req));
        let event = null;
        if (payload.hook_event_name) {
          event = eventFromHookPayload(payload);
        } else if (payload.type === 'manual' && payload.minutes > 0 && payload.description) {
          event = {
            ts: payload.ts || new Date().toISOString(),
            type: 'manual',
            minutes: Number(payload.minutes),
            description: String(payload.description).slice(0, 1000),
            client: payload.client,
            matter: payload.matter,
            code: payload.code,
            source: payload.source || 'api',
          };
        }
        if (!event) return send(res, 400, { error: 'unrecognized event' });
        store.appendEvent(event);
        return send(res, 200, { ok: true });
      }

      if (route === 'GET /api/requests') {
        const { listRequests, outstanding } = require('./lawpay');
        const requests = listRequests(store.readEvents());
        return send(res, 200, { requests, outstandingCents: outstanding(requests) });
      }

      if (route === 'POST /api/lawpay/link') {
        const { buildPaymentRequest, markRequested } = require('./lawpay');
        const body = JSON.parse(await readBody(req));
        const config = store.readConfig();
        const q = new URLSearchParams();
        for (const k of ['from', 'to', 'client', 'matter']) if (body[k]) q.set(k, body[k]);
        const { entries } = loadEntries(q);
        let request;
        try {
          request = buildPaymentRequest(entries, config, {
            from: body.from,
            to: body.to,
            email: body.email,
            description: body.desc,
          });
        } catch (err) {
          return send(res, 400, { error: err.message });
        }
        let emailed = false;
        if (body.send && !body.dryRun) {
          if (!body.email) return send(res, 400, { error: 'send requires an email address' });
          const { sendPaymentEmail } = require('./email');
          try {
            await sendPaymentEmail(config, {
              to: body.email,
              clientName: body.client || '',
              amountCents: request.amountCents,
              description: request.description,
              payUrl: request.url,
            });
            emailed = true;
          } catch (err) {
            return send(res, 502, { error: `Email failed: ${err.message}. Entries were NOT marked.` });
          }
        }
        if (!body.dryRun) markRequested(request);
        return send(res, 200, {
          url: request.url,
          reference: request.reference,
          amountCents: request.amountCents,
          description: request.description,
          included: request.included.length,
          skipped: request.skipped,
          emailed,
          dryRun: !!body.dryRun,
        });
      }

      if (route === 'POST /api/requests/paid') {
        const { markPaid } = require('./lawpay');
        const { reference } = JSON.parse(await readBody(req));
        try {
          const paid = markPaid(reference, store.readEvents());
          return send(res, 200, { ok: true, reference, amountCents: paid.amountCents });
        } catch (err) {
          return send(res, 400, { error: err.message });
        }
      }

      if (route === 'GET /api/config') {
        const config = store.readConfig();
        const out = {};
        for (const k of CONFIG_KEYS) out[k] = config[k];
        return send(res, 200, out);
      }

      if (route === 'POST /api/config') {
        const patch = JSON.parse(await readBody(req));
        const config = store.readConfig();
        for (const k of CONFIG_KEYS) {
          if (k in patch) config[k] = NUMERIC_KEYS.includes(k) ? Number(patch[k]) : patch[k];
        }
        store.writeConfig(config);
        return send(res, 200, { ok: true });
      }

      if (route === 'GET /export.csv') {
        const { config, entries } = loadEntries(url.searchParams);
        res.setHeader('content-disposition', 'attachment; filename="matterproof.csv"');
        return send(res, 200, csvReport(entries, config), 'text/csv');
      }

      if (route === 'GET /export.ledes') {
        const { config, entries } = loadEntries(url.searchParams);
        res.setHeader('content-disposition', 'attachment; filename="matterproof.ledes.txt"');
        return send(res, 200, ledesExport(entries, config, {
          from: url.searchParams.get('from') || undefined,
          to: url.searchParams.get('to') || undefined,
        }), 'text/plain');
      }

      if (route === 'GET /export.html') {
        const { config, entries } = loadEntries(url.searchParams);
        return send(res, 200, '<!doctype html><html><head><meta charset="utf-8">' +
          htmlInvoice(entries, config, {
            from: url.searchParams.get('from') || undefined,
            to: url.searchParams.get('to') || undefined,
          }) + '</html>', 'text/html');
      }

      if (route === 'GET /export.txt') {
        const { config, entries } = loadEntries(url.searchParams);
        return send(res, 200, textReport(entries, config, 'Matterproof Timesheet'), 'text/plain');
      }

      send(res, 404, { error: 'not found' });
    } catch (err) {
      send(res, 500, { error: err.message });
    }
  });
}

function serve({ port = 4321, host = '127.0.0.1' } = {}) {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

module.exports = { createServer, serve };
