---
name: orca-workspace
description: >-
  Operate the multi-agent Mac workspace set up by orca-multi-agent-blueprint: health check and
  profile sync (deploy.sh, doctor.py), scratch/test folders and reversible TTL cleanup
  (agent-governor), disposable iOS simulators and QEMU VMs (agent-test-device), and quiet Xcode
  logs / structural search (xcbeautify, ast-grep). Use for agent storage inventories, workspace cleanup, leftover test
  devices, "清理工作区 / 清理闲置测试虚拟机", or when a doctor report needs action.
---

# orca-workspace

Blueprint checkout: `{{BLUEPRINT_DIR}}`

## Health and sync

```bash
python3 "{{BLUEPRINT_DIR}}/scripts/doctor.py" --summary   # exit 0 healthy · 1 attention · 2 check failed
"{{BLUEPRINT_DIR}}/deploy.sh" --sync-profiles             # skills, MCP servers, rules, hooks → every agent
"{{BLUEPRINT_DIR}}/deploy.sh" --apply                     # re-deploy from config.env
```

Report `summary.attention` word for word; do not claim success while it lists items.

## Folders and cleanup (`agent-governor`)

```bash
SCRATCH_DIR="$(agent-governor scratch --topic <topic>)"   # work/_scratch, 3-day TTL
TEST_DIR="$(agent-governor test-dir --topic <topic>)"     # work/_tests, 7-day TTL
agent-governor audit                                      # inspect rules, skills and project layout
agent-governor triage --json                              # inventory legacy work folders
agent-governor gc --workspace-only --json                 # preview workspace files, sizes and protection reasons
agent-governor gc --workspace-only --apply --json         # apply that scope and return a batch manifest
```

Pass `--root <project>` to inspect one project and its nested repositories. Omit `--workspace-only` to
include home caches, Antigravity config backups, simulators and LaunchServices. Use both
`--skip-simulators --skip-launchservices` for filesystem-only cleanup in that wider scope. Repeat the
preview flags when applying. After a branch merges via `agent-ship`, eligible unpinned default-TTL
leases inside that worktree are released so normal GC reclaims them after the idle grace window
instead of waiting 3-7 days.

Filesystem entries move to same-volume Trash. Read `protected_skips` and `errors`, and keep the returned
`manifest` path. Preview recovery with `agent-governor restore "<manifest>" --dry-run` and restore with
`--apply`. Simulator deletion and LaunchServices unregistration are external actions logged in the manifest.

## Disk and naming audits

Use `df -kP` for free space and `du -x` per requested volume. Record access errors.
APFS clones, including Chrome signature clones, can share blocks. Directory totals measure
allocated blocks; moving files to same-volume Trash preserves them until emptied.

```bash
agent-governor inventory --json                         # agent homes and Claude task temp
agent-governor inventory --root "/path/to/profile/home" --json
agent-governor audit --json                             # layout details, including historical names
```

Check coverage before interpreting sizes. Inventory skips symlinks and nested filesystems and
counts hard-linked files once per run. For system simulator temp, inspect `/private/var/tmp`
on demand; a device may live in a custom device set. For migration copies, matching session IDs
alone cannot establish matching content. Check references before moving historical output paths.
For chat naming, verify the display name, project alias and title ownership independently.

At handoff, record the location of unique evidence and any pending acceptance check in the
existing task or PR when applicable. Scratch leases already identify the project, owner and task.

## Disposable test devices (`agent-test-device`)

```bash
agent-test-device simulator --type com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro -- ./test-ios
agent-test-device qemu qemu-system-aarch64 -M virt -display none \
  -drive file=/path/to/base.qcow2,format=qcow2 -- ./test-vm
```

Each run owns one instance (`AGENT_TEST_UDID`, `AGENT_TEST_QMP`) and removes only that instance on exit.

Reclaiming leftovers: a temporary name, a count or an idle state never proves an instance is finished.
Match it to its creation record and confirm no active owner or lease first; list uncertain ones for the user.

- **iOS simulators**: inspect `ephemeral_simulators` from `agent-governor gc --json`, and verify each UDID
  against `creation_receipt` (written after `simctl create` returns its UDID). Receipt-less legacy devices
  can be inventoried on demand with `gc --broad-simulator-names --dry-run --json`. This flag also admits
  name-only matches when applied. Applying the full GC also processes its other candidates. It reserves each
  simulator, rechecks shutdown state, owner and idle time, then deletes eligible devices. Device data cannot
  be restored from the Trash manifest.
- **QEMU**: match the QMP socket and runtime folder to the launch record → stop through QMP → confirm the
  process exited and nothing holds the disks → remove the disposable folder.
- **Other VM managers**: match the instance ID you created → stop and wait → delete the instance and its
  private disk → list again and report what was removed or skipped.

## Build hygiene & shared simulators

- **Shared simulators**: check `PRIMARY_SIMULATOR_UDID` / `SECONDARY_SIMULATOR_UDID` in `{{BLUEPRINT_DIR}}/config.env` (or `~/.orca/guard.env`). Never run two iOS test suites against the same UDID concurrently; give each parallel `xcodebuild` its own `-derivedDataPath` under `work/_tests/`, `work/_scratch/` or `Data/`.
- **LaunchServices hygiene**: keep build outputs inside `.metadata_never_index` folders and never leave temporary `*Tests-Runner.app`, `*.xctrunner`, or scratch `.app` bundles registered in macOS LaunchServices (`🚫` ghosts). Unregister finished scratch apps with `lsregister -u <path>` (`agent-governor gc` / `agent-hygiene` also sweeps leftovers).
- **Build artifacts across worktrees**: Rust `target/` and per-worktree `DerivedData`/`node_modules` multiply rapidly across parallel checkouts. Use `sccache` for shared Rust compilation caching across parallel worktrees (avoid sharing one mutable `CARGO_TARGET_DIR` across concurrent writers due to Cargo lock contention), retire merged worktrees promptly (`just archive-worktree`), and check `doctor.py --summary` for low NAS free space or broken LaunchAgent entrypoints.
- **External media drives**: when `BACKUP_MEDIA_PATH` points to an external volume (e.g. `/Volumes/...`), verify the mount exists before writing and never create mountpoint stub directories under `/Volumes/`.

## CLI patterns

- Quiet Xcode output (errors and warnings only): `set -o pipefail && xcodebuild test … 2>&1 | xcbeautify --quiet`
- Structural search / rewrite: `ast-grep run -p '$OBJ.perform($$$ARGS)' -l swift .` (add `-r '…' -U` to rewrite)
