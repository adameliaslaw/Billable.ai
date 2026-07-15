# Matterproof

**Proof of work for every matter.** An evidence-grade ledger of AI work,
kept like a timesheet.

AI now does real work on client matters — drafting, research, analysis — and
that creates a bookkeeping problem the billing stack can't see: *what did the
AI do, on whose matter, for how long, and who reviewed it?* Matterproof
records every step Claude takes, contemporaneously, and turns the record into
attorney-grade time entries you review before anything reaches a bill:

- **Actual time, honestly kept** — entries reflect recorded activity rounded
  to 6-minute (0.1 hr) increments, with idle gaps capped so
  away-from-keyboard time is never counted. Aligned with **ABA Formal
  Op. 512**: bill actual time, never time "saved." See [ETHICS.md](ETHICS.md).
- **Attorney review workflow** — a local web dashboard where you approve,
  adjust, or write off every entry before billing. Review decisions are
  stored apart from the raw ledger, preserving the underlying record as your
  supervision/audit trail.
- **UTBMS activity codes & generated narratives** — *"Reviewed and analyzed
  6 files; drafted and revised 3 documents re: fix login bug."*
- **Client/matter routing** by project directory.
- **AI cost pass-through** — disclosed as a separate expense computed from
  unrounded runtime, never blended into fees.
- **Exports that fit the billing stack** — terminal timesheet, CSV,
  **LEDES 1998B**, and a printable HTML statement.
- **Local-only by design** — no cloud, no telemetry; the dashboard binds to
  127.0.0.1. See [PRIVACY.md](PRIVACY.md).

Zero dependencies. Node 18+.

## Quick start

```bash
git clone https://github.com/adameliaslaw/billable.ai
cd billable.ai
npm link                      # puts `billable` on your PATH

cd ~/my-project
billable init                 # install Claude Code capture hooks here
billable init --global        # ...or once for every project

billable config rate 250      # hourly rate (optional; omit to track hours only)
billable config aiCostPerHour 6   # optional AI cost pass-through
billable matter ~/my-project "Acme Corp" "ACME-001 Website Dispute"
```

Every Claude Code session is now recorded automatically. Then:

```bash
billable serve                # review dashboard at http://127.0.0.1:4321
billable status               # today's totals + unreviewed count
billable report               # timesheet in the terminal
billable report --from 2026-07-01 --to 2026-07-31 --format ledes --out july.ledes.txt
billable report --format html --out statement.html
```

## The dashboard

`billable serve` opens a local review queue: filter by period and client,
edit hours and narratives inline, mark entries **Reviewed** or **No charge**,
and export CSV / LEDES / statements — the attorney-facing surface for the
whole system. It also exposes a localhost capture API (`POST /api/log`) that
future capture surfaces (browser extension, desktop agent, e-mail digests)
can write to.

## Capture surfaces

| Surface | How |
|---|---|
| **Claude Code** | Automatic, via hooks installed by `billable init` |
| **claude.ai chat / Cowork** | `billable import conversations.json` — parses your [claude.ai data export](https://claude.ai) into per-sitting entries reconstructed from message timestamps (re-import safe; deduplicated) |
| **Anything else** | `billable add --minutes 18 --desc "..." --client "Acme"` or `POST http://127.0.0.1:4321/api/log` |

## How time is computed

A **task** runs from your prompt until Claude stops. Its duration is the span
of recorded activity with gaps capped (default 5 min), rounded **up** to the
billing increment with a per-task minimum — exactly how a timekeeper records
tenths. Every derived entry then awaits your review.

| Setting | Default | Meaning |
|---|---|---|
| `rate` | `0` | Hourly rate; `0` reports hours only |
| `aiCostPerHour` | `0` | Disclosed AI cost pass-through per runtime hour |
| `incrementHours` | `0.1` | Billing increment (`0.25` for quarter-hour billing) |
| `minimumHours` | `0.1` | Minimum per task |
| `idleCapMinutes` | `5` | Max billable gap between recorded steps |
| `capturePrompts` | `true` | `false` keeps prompt text out of the ledger entirely |
| `firmName`, `firmId`, `timekeeperId`, `timekeeperClass` | — | Used in LEDES export |

`billable config <key> <value>` sets any of them. Data lives in `~/.billable/`
(override with `BILLABLE_HOME`).

## Activity codes

| Claude activity | Code | Billed as |
|---|---|---|
| Reading / searching files | A104 | Review/analyze |
| Editing / writing files | A103 | Draft/revise |
| Web search & research | A102 | Research |
| Running commands & tests | A110 | Manage data/files |
| Delegating to subagents | A101 | Plan and prepare |
| Asking you questions | A106 | Communicate (client) |

## Commands

```
billable init [--global]        Install Claude Code capture hooks + create config
billable serve [--port 4321]    Review dashboard + capture API (local only)
billable log                    (called by hooks) record one event from stdin
billable add                    Record a manual time entry
billable import <file>          Import a claude.ai data export
billable status                 Today's totals
billable report                 Timesheet (text | csv | html | ledes)
billable config [key value]     Show or set configuration
billable matter <dir> <c> <m>   Bill a project directory to a client/matter
```

## Development

```bash
npm test    # zero-dependency test suite
```

## Disclaimer

Matterproof records AI activity and formats it like legal time entries.
Whether and how AI-assisted work may be billed is governed by your
jurisdiction's rules of professional conduct and your engagement agreements —
review every entry before billing, and read [ETHICS.md](ETHICS.md).
