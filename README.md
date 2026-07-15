# Billable.ai

**Track Claude's work the way an attorney bills time.**

Billable.ai hooks into [Claude Code](https://code.claude.com) and records every
step Claude takes — each prompt, each tool call, each completed task — then
rolls that activity up into attorney-style time entries:

- **6-minute (0.1 hr) increments** with a configurable minimum charge per task
- **UTBMS activity codes** (A102 Research, A103 Draft/Revise, A104 Review/Analyze, …)
- **Billing narratives** generated from what Claude actually did
  (*"Reviewed and analyzed 6 files; drafted and revised 3 documents re: fix login bug."*)
- **Client/matter routing** by project directory
- **Idle-gap capping** so away-from-keyboard time is never billed
- Exports as a terminal timesheet, **CSV** (drops into legal billing systems), or a printable **HTML statement**

Zero dependencies. Node 18+.

## Quick start

```bash
git clone https://github.com/adameliaslaw/billable.ai
cd billable.ai
npm link          # puts `billable` on your PATH (or run bin/billable.js directly)

# In any project you work on with Claude Code:
cd ~/my-project
billable init                 # installs capture hooks in .claude/settings.json
billable init --global        # ...or once, for every project, in ~/.claude/settings.json

billable config rate 250      # your hourly rate (optional; omit to track hours only)
billable matter ~/my-project "Acme Corp" "ACME-001 Website Dispute"
```

From then on, every Claude Code session in that project is recorded
automatically. At any point:

```bash
billable status               # today's hours at a glance
billable report               # timesheet in the terminal
billable report --from 2026-07-01 --to 2026-07-31 --format html --out july.html
billable report --format csv --out july.csv
```

### Sample timesheet

```
Date        Client     Matter     Code  Description                                          Steps  Hours  Amount
----------  ---------  ---------  ----  ---------------------------------------------------  -----  -----  -------
2026-07-15  Acme Corp  ACME-001   A103  Reviewed and analyzed 6 files; drafted and revised…  11     0.4    $100.00
2026-07-15  Acme Corp  ACME-001   A104  Reviewed and analyzed 14 files re: audit auth flow.  14     0.3    $75.00

Total: 2 entries, 25 steps, 0.7 hours, $175.00
```

## How time is computed

A **task** runs from your prompt until Claude stops. Its duration is the span
of recorded activity, with gaps between steps capped (default 5 minutes) so
idle time isn't billed. The result is rounded **up** to the billing increment
(default 0.1 hr) with a minimum charge per task (default 0.1 hr) — exactly how
a timekeeper records tenths.

| Setting | Default | Meaning |
|---|---|---|
| `rate` | `0` | Hourly rate; `0` reports hours only |
| `incrementHours` | `0.1` | Billing increment (use `0.25` for quarter-hour billing) |
| `minimumHours` | `0.1` | Minimum charge per task |
| `idleCapMinutes` | `5` | Max billable gap between recorded steps |

Change any of them with `billable config <key> <value>`. Data lives in
`~/.billable/` (`ledger.jsonl` + `config.json`); override with `BILLABLE_HOME`.

## Claude chat & Cowork sessions

Claude's web chat and Cowork don't expose hooks, so log that work manually —
it lands in the same ledger and the same reports:

```bash
billable add --minutes 18 --desc "Claude chat: researched venue transfer standards" \
             --client "Acme Corp" --matter "ACME-001" --code A102
```

## Activity codes

Claude's tools map to UTBMS-style activity codes automatically:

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
billable log                    (called by hooks) record one event from stdin
billable add                    Record a manual time entry
billable status                 Today's totals
billable report                 Timesheet (text | csv | html)
billable config [key value]     Show or set configuration
billable matter <dir> <c> <m>   Bill a project directory to a client/matter
```

## Development

```bash
npm test    # zero-dependency test suite
```

## Disclaimer

Billable.ai records AI activity and formats it like legal time entries. Whether
and how AI-assisted work may be billed to clients is governed by your
jurisdiction's rules of professional conduct and your engagement agreements —
review entries before billing.
