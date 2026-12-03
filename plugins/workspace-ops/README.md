# Workspace Ops Radar (Orca Plugin)

A `trusted-worker` Orca plugin with an HTML sidebar panel, bundled in `orca-multi-agent-blueprint`.
It watches a multi-agent Mac workspace — reversible TTL cleanup, disk space, live agents,
orchestration workers, background jobs — and hands problems to an Orca Bot whose answers come
back into the panel.

## The panel

One calm home page answers "is everything fine, and what needs me?"; details open as pages
(slide in, Esc or ‹ to go back).

| Home section | What it shows | One-tap actions |
| --- | --- | --- |
| Status | A one-line verdict (all good / N things need you / N critical), next cleanup, last update | Refresh, settings |
| Needs you | Critical alerts, the Bot's latest reply, agents waiting on you, other warnings | **Go** (focuses the exact terminal pane), hand to the Bot, dismiss for 24 h, mute until it changes, ✓ / **Mark all read** for replies |
| Cleanup | Countdown to the next `agent-governor` run, what the next run will clear, Orca worktree cleanup, history | **Clean now** (to Trash, with an **Undo** toast), preview, session-end or deep cleanup |
| Space | Free space with a capacity bar (hatched = reclaimable), 7-day free-space trend and forecast, top folders | Opens the full ranking |
| Agents | Running / waiting / blocked counts, busy workspaces, orchestration workers that exited without reporting | Click a row to jump to it |
| Bot | Where messages go (with automatic fallback), the Bot's latest analysis, a composer | Ask the Bot anything about the workspace |
| System | LaunchAgent jobs, `doctor.py`, startup-context token budget, test devices | Opens the details |

Pages: **Cleanup** (Trash receipts with per-batch undo, scheduled-run chart and log, worktrees to
retire with safe archiving), **Space** (search, category filters, `.keep` protection, archive),
**Agents** (all workspaces, on-demand memory/CPU sampling, orchestration workers), **Bot**
(chat routing, auto-handoff mode, every reply, send log), **System** (jobs, doctor, token audit,
muted alerts) and **Settings**.

Settings apply as you change them. The cleanup plan (interval, `_scratch` / `_tests` /
DerivedData / cache / temp TTLs, minimum idle time, Xcode and simulator sweeps) is written to
`~/.orca/hygiene.env`, which the hourly hygiene job and manual cleanups both read. Alert
thresholds, desktop notifications, **quiet hours** (no notifications or auto-handoffs; sent once
the window ends) and the refresh interval live in the plugin's own settings and storage.

## Bot feedback loop

1. Alerts go to the Bot automatically (critical only by default, at most once per issue per
   6 hours) or by hand; you can also type a question.
2. If the Home chat is out of quota or failing, the message goes to another open chat,
   preferring a different model, or to a new chat.
3. Each handoff carries a marker (`ops-radar#<id>`). The worker reads the chat back
   (`orca agent read`) and, once the Bot's turn is done, shows its final answer under
   **Needs you** with a desktop notification. The Bot is told not to reply to the plugin.
4. Each answer to an alert handoff restates the current situation, so only the latest one stays
   under **Needs you**; older unread ones fold into the Bot page history. Answers to your own
   questions stay until read. Clear one with its ✓, all with **Mark all read**, or by opening
   the chat. Doctor alerts ignore live numbers (free GiB, restic lock ids), so a drifting value
   is the same issue and is handed off at most once per 6 hours.

## How it works

- **Worker** (`src/worker.ts`): collectors in `src/collectors.ts` (subprocesses via `execFile`
  with argument arrays and timeouts), pure logic in `src/core.ts`, the shared contract in
  `src/protocol.ts`. Fast telemetry and gc previews run in the action queue; the ~20 s storage
  scan and the health checks run in a background lane so button presses never wait on them.
  Snapshots are deduplicated, kept well under Orca's 256 KiB post limit (Trash batch items load
  on demand), and re-sent every 2 minutes as a heartbeat.
- **Panel** (`panel/`): plain ES modules, no build step and no network. `lib/vdom.js` is a small
  keyed virtual DOM: updates patch only what changed (no flicker, focus and scroll are kept),
  with enter/leave and reorder animations. `lib/model.js` derives everything the views show;
  `views/` holds the home page, the detail pages, settings and shared UI. Colours come from
  Orca's theme variables, so light, dark and custom themes all work.
- Cleanup moves eligible files to the Trash. **Undo** restores the files recorded in the manifest.
  Enabled device and LaunchServices sweeps also delete eligible simulators or unregister app records.
  The panel reports those actions separately. Archiving writes a snapshot and, for Git worktrees,
  a bundle into `AI/Archive/` and keeps the worktree.
  `.keep` toggles are limited to `work/` subfolders, `AI/Data` and DerivedData.

## Load into Orca (local development)

```bash
orca plugin types plugins/workspace-ops          # typings for the editor and tsc
orca plugin inspect plugins/workspace-ops --json  # what it contributes and the access it asks for
orca plugin dev load plugins/workspace-ops        # prints the --approve fingerprint on first load
orca plugin open local.workspace-ops-radar --panel ops-radar
```

Requested access: `workspace:read`, `workspace:write` (open workspaces, focus terminals),
`agent:read`, `notifications:show`, `storage:own`, `settings:own`.

## Verify & test

```bash
cd plugins/workspace-ops
orca plugin validate . --json
orca plugin test . --json                          # worker, core logic and panel view model
orca plugin check . --json
npx -p typescript@5.8 tsc -p . --noEmit            # worker types
npx -p typescript@5.8 tsc -p tsconfig.panel.json   # panel JS, checked against src/protocol.ts
```

The blueprint's Python suite (`tests/test_workspace_ops_plugin.py`) also checks the manifest,
that every panel module imports only existing relative files, and the syntax of each module.
