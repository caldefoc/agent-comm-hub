# Changelog

## 0.14.0 (2026-12-21)

- **Doc-mutation journaling.** Every accepted `bridge_doc_put` /
  `bridge_doc_delete` writes one hub journal line naming the actor and the
  document: `doc put: brief.md by overseer`, `doc delete: brief.md by
  overseer`. A restricted put appends the allowlist COUNT only —
  `(restricted: 2 principals)` — never principal names; an idempotent delete of
  an absent doc is still journalled, marked `(absent — no-op)`. Boot restores
  deliberately stay silent. The event rides a new optional `AgentHub` callback
  (`onDocMutation`), so any future non-tool writer is covered too. Doc names and
  actor ids are now visible to journal readers (operator-level on the VPS) —
  the accepted trade for having an audit trail at all.
- **Durability side-fix (J5).** Doc mutations now mark the SQLite store dirty
  and flush synchronously before the tool ack — previously a lone doc write
  rode along on the next flush caused by unrelated activity, so a crash in
  between lost it.
- Tool count stays 45; no tool-schema, admin-console, or wake-contract changes.

## 0.13.0 (2026-12-21)

- **Per-document visibility (`visibleTo`).** A shared document can now name the
  peers and groups allowed to read it (up to 32 principals, each validated AT THE
  WRITE against known peers and existing groups — a typo is refused, never
  stored). Everyone outside the allowlist sees nothing: `bridge_docs` omits the
  row entirely and `bridge_doc_get` fails with the byte-identical unknown-name
  error, so the existence of a private title stays private. Managers always read
  and delete. Group entries resolve LIVE — removing a peer from the named group
  revokes their read without touching the doc.
- **The allowlist rides the upsert**: `bridge_doc_put` without `visibleTo` keeps
  a doc's current list (a text edit can never accidentally publish), explicit
  `visibleTo: []` clears it back to fleet-visible, and a new doc without it is
  fleet-visible like today.
- **Delegation-time coverage.** `bridge_task { docs }` additionally refuses any
  restricted doc that not EVERY current assignee can read (a group `to:` means
  every member), using the same `unknown docs:` refusal text — a guessed name
  learns nothing. Later group changes never retroactively break a live task;
  reads stay gated per doc.
- **SQLite**: the `docs` table gains a `visible_to` column via a guarded
  migration (the live VPS needs no manual step); a corrupt ACL row is skipped at
  restore, never trusted. `bridge_export`/import payloads carry `visibleTo`
  (additive — an older hub ignores it).
- **Admin console**: the docs form gained a Visible-to chips multi-select
  (peers + groups, empty = "Everyone", prefilled on overwrite, untouched = keep),
  the docs table a visibility column (`Everyone` vs `n principals`), and the
  delegate chips now simply list what the server allowed — no client-side ACL.
- Tool count stays 45; the wake-message contract is untouched (no adapter
  redeploy needed for this wave).

## 0.12.0 (2026-12-19)

- **Task mutation authority: edit any live task, delete any finished one.**
  `bridge_task_edit { ref, prompt?, context?, deliverable?, priority? }` — open to
  the task's sender and to managers — changes a NON-terminal task: a wake still
  sitting in a mailbox is rewritten in place and re-sorted under the new priority,
  while an assignee that already received it gets a `from: "hub"` notice (hub
  notices bypass every wait filter, so no waiter can miss the change). Edits
  invent no ack-timeline entries and never fire `task_changed` — the status did
  not move. `bridge_task_cancel` now accepts a manager for ANY task and runs the
  sender path: every live assignee is stopped and notified. `bridge_task_delete`
  removes terminal rows only — the ledger stops accumulating stale clutter while
  the message history stays as the conversation record.
- **Shared-document store.** `bridge_doc_put` / `bridge_doc_delete` are
  manager-only; `bridge_docs` (summaries, no bodies) and `bridge_doc_get` (full
  text) are open to every peer. Caps: 100 documents hub-wide, 256 KB per
  document (plain text only). `bridge_task { docs }` attaches up to 8 documents
  by name, refuses unknown names AT DELEGATION, and the delivered wake carries a
  `Read docs (bridge_doc_get): …` line — the ledger keeps the original prompt.
  Documents persist with the task ledger, so they survive a restart.
- **`bridge_register` with no arguments is now callable as a whoami.** The
  handler has always documented "missing peerId = keep the identity I already
  have" (and the desktop suite calls it that way), but the schema still listed
  `peerId` as required, so the entry validator rejected the call before the
  handler ever saw it. The no-op now answers with the session's bound identity —
  the admin console's "who am I on this token" probe depends on it.
- **Admin console: task authority, shared documents, ledger aging.** Task rows
  gained Edit / Delete / Cancel buttons, shown to the task's sender or a manager,
  with the delegate and edit forms attaching shared docs as chips (max 8). A
  created column shows each task's date and age. A new Shared documents panel
  lists the store with a manager upload form (paste or pick a `.txt`/`.md`
  file), a full-text viewer with copy, and delete. The console now resolves its
  own peer id from the token (a no-op `bridge_register`) instead of assuming a
  fixed name, and a failed ledger read no longer breaks the whole refresh —
  non-manager tokens get the full read-only dashboard.

## 0.11.0 (2026-10-29)

- **Only a task's assignee can move its ledger**: an ack from any other peer is
  refused instead of quietly rewriting `status`/`artifacts`. A chat or notice
  that merely quotes a `ref` still passes through, so correlation is unchanged.
- **A dropped task is reported, not forgotten**: when a task message is dropped
  (rate, overflow, expiry, dead letter) the ledger gets a `system` event that
  moved no state and the sender receives a `from: "hub"` notice naming the task.
  The task stays open — a dead letter can still be revived, and overflow/rate can
  be driven by third-party traffic; only a peer that cannot come back
  (unregister, parked-mailbox expiry) settles a task as `failed`.
- **Manual-ack leases survive a restart**: an uncommitted lease is exported with
  the mailbox (expired leases included — expiry is the consumer's decision, not
  the snapshot's) and is handed out again after the hub starts, so a message can
  no longer sit in neither the queue nor the database. `attempts` remains
  memory-only, which makes `maxAttempts` a bound per process.
- **`input-required` and `priority` survive a restart**: a task waiting for an
  answer is still `input-required` after a restart (`bridge_task_status` and
  `bridge_task_input` keep working), and a restored message keeps its priority
  instead of every message reading back as priority 0.
- **`bridge_tasks` filters on every ledger status** (`input-required` and
  `canceled` included) from one shared list, so the filter and the ledger can no
  longer drift apart.
- **Peer ids and group ids are one namespace in both directions**: a peer can no
  longer register under an id a group owns, and a group can no longer be created
  under a peer's id — either would hijack every unicast to that id into a
  fan-out. `all` and `hub` stay reserved on both sides.
- **`bridge_rename` respects a token-bound identity**: a session whose id comes
  from its access token can no longer re-key itself, or claim an id another token
  owns, without manager rights.
- **`bridge_wait` can wait for an outcome**: `terminalOnly` / `statuses` narrow a
  `ref` wait to the ack you actually want, a plain `ref` wait also matches the
  chat an assignee sends its result in, and a timeout now carries the task's
  current ledger status so "nobody answered" is distinguishable from "the hub
  already judged it done".
- **New SSE event `task_changed`**: `{taskId, status, a2aState, updatedAt}`, sent
  when a task's ledger status actually moves, to its sender and assignees only.
  Additive — a client that does not know the event ignores it.
- **Sending into a group requires membership**: `bridge_chat` / `bridge_notice` /
  `bridge_task` addressed to a group id are refused for peers that were never
  added to it.
- **Dead letters, ack timelines and lease accounting are bounded**: at most 200
  dead letters per peer (the oldest is evicted and counted), a per-assignee ack
  timeline cap that keeps the drop evidence when it trims, and a `bridge_commit`
  that no longer releases a lease it never held.

## 0.10.0 (2026-10-11)

- **Session lifecycle**: an unused session (no live SSE stream) is forgotten after
  `--session-ttl-ms` (default 30 min; `0` = off). Clients get 404 and
  re-initialize per the MCP spec; the hub re-registers them under the same peer id
  with the mailbox intact.
- **Per-peer mailbox rate limit**: `--rate-per-min` caps how fast one peer's
  mailbox accepts mail (`0` = unlimited, the default). Excess is counted as
  `droppedRate` in the roster and `bridge_metrics`; a waiting peer is never
  throttled.
- **Message priority**: `bridge_chat` / `bridge_notice` / `bridge_task`
  accept `priority` (0|1|2, default 0). A mailbox delivers high priority first;
  overflow drops the LEAST important queued message (oldest within a priority —
  unchanged from "oldest dropped" when no priority is set).
- **Parked-mailbox expiry reconciles the task ledger**: a task whose mailbox was
  destroyed by `--parked-ttl-ms` now fails with a system event naming the peer,
  instead of staying `pending` forever.
- **`--parked-ttl-ms` works with the idle GC disabled**: turning
  `--peer-idle-timeout-ms` to 0 no longer disables mailbox expiry; a dedicated
  reaper keeps the two settings independent.
- **`bridge_metrics`**: per-peer (`sent`/`received`/`acked`/`queued`/
  `inFlight`/`deadLettered`/drops) and global (`messagesTotal`, waiters,
  `tasksByStatus`) operational counters.
- **`bridge_events`**: the hub's own operational event stream
  (`peer_joined`/`peer_left`/`peer_parked`/`mailbox_dropped`/
  `task_transition`/`runner_started`/`runner_finished`) with a monotonic
  `since` cursor.
- **Remote auth hardening**: an SSE stream now requires the SAME session's token.
  A foreign token could previously attach to another user's session and receive
  their pushes (including message content) while locking the real owner out.
- **SSE response headers**: every response (401/403/405 and 200) names the
  protocol version, and `Mcp-Protocol-Version` no longer echoes a client-supplied
  unsupported value.
- **Validation order unified**: POST and GET/SSE both check auth → protocol
  version → session, so the same request gets the same status code either way.
- **Six more agents**: zed, amp, continue, cline, roo-code, amazon-q. Filename
  globs (`cli-agents/*.json`) are supported in the registry.
- **setup idempotency fixes**: the JSON merge compares the whole entry (Gemini's
  `httpUrl` entry is no longer rewritten on every run, which used to leave a
  fresh `.bak-` file behind each time), and a TOML `url` change is actually
  written instead of being reported as unchanged.
- **app**: the unreachable `lint` script is removed (eslint was never installed);
  NFR-6/7 updated to match; the vestigial `unread.count` column is dropped
  (schema v4) with a migration.

## 0.9.1 (2026-09-22)

- **Task delivery time is recorded**: the ledger row is now written before the
  task is dispatched, so the per-assignee `deliveredMs` (first handoff or queue
  drain) is actually filled in instead of staying empty.
- **Long SLAs are honoured**: a `timeoutMs` beyond ~24.8 days used to be
  truncated by the timer limit and fire immediately. The deadline is re-armed
  in segments, so any positive duration behaves as written — cold restarts
  included.
- **`hop` survives a restart**: the reply-chain depth is persisted with the
  message, so a restart can no longer let a chain slip past the `MAX_HOP` cap.
  Older state files load unchanged (a missing depth counts as chain start).
- **`bridge_task_status` is readable by the assignee**: the assignee of a group
  task — and any member of its group — can read the task they were handed;
  every other peer still needs manager rights.
- CLI: `--help` reports the real `--manager-peers` default
  (`agent-hub-cli,hub-admin`).

## 0.9.0 (2026-09-22)

- **Task ledger state machine**: `bridge_ack` gains a non-terminal `working`
  status plus an optional `progress` (0-100), so a long-running task reports
  intermediate beats instead of one terminal jump. The four original statuses
  keep working; illegal transitions and any ack after a terminal status are
  still recorded on the timeline with `applied: false` and never reopen the
  task. `bridge_task_status` / `bridge_tasks` show the new `working` state,
  the progress of each ack, and a per-assignee row (status, first-delivery
  time, its own ack slice) for broadcast and group tasks.
- **Soft task SLA (`timeoutMs`)**: `bridge_task` accepts an optional
  `timeoutMs`. When it expires without a terminal ack the hub moves a
  still-open task to the new `timeout` status and appends a hub-synthesized
  timeline event (`system: true`); terminal tasks are left alone. SLA timers
  are re-armed when the ledger is restored, so a restart does not silently
  drop a running deadline.
- **Threads and hop-limited reply chains**: messages now carry an optional
  `threadId` — settable on `bridge_chat` (which also accepts a `ref` for
  replies) and `bridge_task`, and filterable in `bridge_wait({ threadId })` —
  so a multi-turn A2A dialog no longer has to share one mailbox slot with
  unrelated traffic. `ref` chains are capped at `MAX_HOP` (5) hops: the 6th
  send is rejected at send time with a `hop limit exceeded` error instead of
  letting two agents ping-pong forever.
- **Ack routing survives history eviction**: `bridge_ack` resolves its target
  from the task ledger first and only falls back to the history ring, so a
  late ack or progress beat still reaches the original sender after a busy
  hub has evicted the task message. `bridge_chat` may also address a group id
  directly.
- **Duplicate history / relay fix**: broadcast and group fan-out used to call
  the history append once per recipient, so one broadcast produced N history
  rows with the same id and fired N SSE relay pushes. A message is now
  recorded exactly once, at send time — group messages enter history and the
  relay view like any other, and the desktop relay shows a message when it is
  sent rather than when a recipient finally drains its waiter.
- **Reliable state persistence**: a message, an offline mailbox change, or a
  task-ledger transition (new task, ack, SLA timeout, first delivery) now
  schedules a state save through the same 500 ms debounce. Previously only
  roster and group events did, so a crash between two such events could lose
  the ledger the admin board reads back. Remote mode also persists the ledger
  to SQLite (new `tasks` table plus `thread_id` columns, migrated in place),
  restoring it — and any pending SLA — on boot.
- **Admin console rewritten**: `/admin` is now a single self-contained React
  page (Tailwind + beui components, built by `npm run build:admin` into
  `assets/admin.html`) in place of the old hand-written HTML. It shows the
  roster with client name/version, source IP and a `walk-in` marker for
  unclaimed anonymous identities; a members-and-tokens panel that issues,
  revokes, and toggles plaintext tokens (the same table as the CLI `auth`
  commands, manager token only); a copyable MCP configuration snippet
  (generic HTTP + opencode + curl probe) generated right after issuing a
  token; a task ledger board; groups; and a read-only message trace. Tables
  size themselves to their contents up to a cap and only scroll internally
  beyond it.
- Compatibility: every field and status added here is optional or additive, so
  agents running an already-installed 0.8.x `SKILL.md` keep working unchanged.
  Test suite grows to 282 checks (156 smoke + 37 setup + 11 ops + 35 herdr +
  23 discovery + 20 e2e).

## 0.8.2 (2026-09-11)

- **Agent skill frontmatter fix**: the shipped `agents/SKILL.md` (and the
  MiniMax Code variant) declared `description:` as a bare multi-line scalar
  whose text contained `Tools:` — a colon YAML reads as a mapping key, so the
  whole frontmatter failed to parse (`mapping values are not allowed here`).
  Agents that drop skills with unparseable frontmatter never registered the
  hub skill at all. The field is now a `>-` folded block. Re-run
  `agent-comm-hub setup` to refresh already-installed copies — `npm update`
  alone does not rewrite skill dirs.
- **Legacy skill directory removed from `install-all.ps1`**: its four
  hard-coded `Sync-Skill … skills/agent-comm-hub` calls are gone, so the script
  no longer writes a second copy next to the `…/skills/agent-hub/` install.
  Every agent, DSH included, takes its skill directory from the global
  `--server-name` option (default `agent-hub`); DSH's registry `serverName`
  override only renames its MCP key. The agent tables in `README.md`,
  `README.zh.md` and `agents/README.md` now list the path the installers
  actually use.

## 0.8.1 (2026-09-06)

- **DSH / MCP-manager collision fix**: `setup` no longer writes
  `serverName: agent-hub` into DSH profile patches. That name is what a
  dynamic MCP-manager `mcp-client` mount typically claims; two instances
  fighting over it aborted the whole DSH plugin tree
  (`serverName "agent-hub" is already in use by another mcp-client instance`).
  DSH static inserts now use the distinct key **`agent-comm-hub`** (registry
  `serverName` override). Re-running `setup` rewrites any older `agent-hub`
  insert; tools appear as `mcp__agent-comm-hub__bridge_*` after a DSH restart.
- If the MCP manager owns the hub mount entirely, undo the static insert with
  `agent-comm-hub setup --remove` and keep the dynamic mount.

## 0.8.0 (2026-09-06)

- **Task ledger & ACK status**: `bridge_task` now records a hub-side ledger.
  New tools: `bridge_task_status(ref)` (current state + full ack timeline) and
  `bridge_tasks({role, status, limit})` (sent / received / all). Status flow:
  `pending → accepted → done|failed`, or `rejected`.
- **`bridge_wait({ ref })`**: long-poll specifically for the ack of one task
  id — other chat/notice traffic no longer steals the slot.
- **P0 mailbox drain fix**: `bridge_wait` no longer empties the whole queue
  and drops everything after the first message. Multi-message bursts and
  reconnect backlogs are fully deliverable via sequential waits.
- **`bridge_history` schema**: `channel` is now declared in the tool schema
  (`additionalProperties: false` clients can read group history).
- **Web admin console**: mode chip (local / remote / limited / offline);
  identity & onboarding panel (invite → one-shot MCP config snippet);
  full endpoint URL when the page is static-hosted; in-page dialog instead
  of `window.prompt` for group send; offline peers can be removed; HTML
  i18n notes render correctly; `hub-admin` is a default manager peer.
- **Skill refresh after update**: `agent-comm-hub update` reminds you to
  re-run `agent-comm-hub setup` — npm replaces the package's `agents/SKILL.md`,
  but skill files already copied into `~/.agents/skills` and per-agent dirs
  are **not** rewritten until `setup` runs again.
- Test suite grows to 271 checks (146 smoke + 36 setup + 11 ops +
  35 herdr + 23 discovery + 20 e2e). Manual live multi-peer script:
  `test/live-multi-peer.mjs`.

## 0.7.2 (2026-09-06)

- **SSE heartbeat**: the hub now sends a `notifications/message` heartbeat
  (`data.event: "heartbeat"`, level `debug`) to every open SSE stream every
  20s. It keeps reverse proxies from reaping idle streams (nginx's default
  60s read timeout silently killed push channels in remote deployments),
  surfaces half-open TCP connections on the next write (the failed write
  drops the stream, so the idle GC can evict the dead peer instead of it
  lingering as a ghost), and gives clients a liveness signal for reconnect
  watchdogs. MCP clients ignore the unknown notification per spec.
- **`GET /healthz`**: an unauthenticated liveness endpoint (`{ok, ts}`) for
  systemd watchdogs, container healthchecks and uptime monitors. It exposes
  no hub state, so it stays open even in remote-auth mode.
- **`--heartbeat-ms <n>`**: CLI override of the SSE heartbeat cadence
  (default 20000), mainly for tests and ops debugging.
- Test suite grows to 263 checks (138 smoke + 36 setup + 11 ops +
  35 herdr control + 23 discovery + 20 e2e against the real CLI
  subprocess).

## 0.7.1 (2026-09-01)

- Fix a misleading desktop warning: the SQLite "state open" line was logged
  at `warn` (stderr), which the desktop GUI surfaced as an `[err]` entry on
  every start even though the hub was running fine. It is now `info`
  (stdout), so the app shows it as a normal startup log. No behavior change.

## 0.7.0 (2026-08-30)

- **Remote mode (server deployment)**: `--auth-tokens <file>` turns on bearer
  authentication — every MCP request must carry `Authorization: Bearer
  <token>`, and each token maps to a fixed peer id + role (`agent` |
  `manager`). Identity comes from the token, not the client-reported name, so
  a team where everyone runs "kimi-code" gets one peer per person instead of
  one shared mailbox (which leaked messages across users — verified in a
  two-machine experiment). Managers may also be authorized via token role.
  Loopback desktop usage is unchanged: without the flag nothing is required
  and nothing changes.
- New `server/` directory: token-table template, deployment recipes for
  内网 (LAN/VPN) and 公网 VPS (Caddy TLS reverse proxy with SSE pass-through),
  and agent-side MCP config examples with the Authorization header.
- **`--allow-join` (LAN/VPN onboarding)**: agents without a token may join;
  each walk-in gets a SESSION-UNIQUE temporary peer id (`join-<name>-<hex>`,
  never mergeable with another walk-in — the same-name shared-mailbox leak
  cannot recur) plus its source IP, shown in the roster. The admin renames
  (认领) them or issues a token to 转正. Keep OFF on the public internet.
- **Token management in the web admin**: `/admin/api/tokens` (manager-gated)
  lets the operator issue/revoke/mask tokens from the page — no SSH needed;
  freshly issued tokens authenticate immediately (in-process reload, no
  2s watcher wait). `agent-comm-hub auth` remains the CLI equivalent.
- Test suite grows to 240 checks (135 smoke + 36 setup + 11 ops +
  35 herdr control + 23 discovery).
- **Group membership is now dynamic**: `bridge_group_add_member` /
  `bridge_group_remove_member` let the group creator or a manager pull peers
  in and kick them out after a channel exists (creator cannot be removed);
  membership edits persist to SQLite and survive restarts.
- Test suite grows to 196 checks (91 smoke + 36 setup + 11 ops +
  35 herdr control + 23 discovery).

## 0.6.0 (2026-08-28)

- **Peer profiles + display aliases**: the hub now keeps identity metadata per
  peer — the client name/version reported at connect, and an optional display
  alias (spaces/CJK allowed). The alias is purely cosmetic: routing, mailboxes,
  history, and acks keep using the immutable peer id, so renaming a peer never
  moves state or drops messages. Aliases survive unregister/reconnect, and are
  carried across a self id-rename. `bridge_peers` / `bridge_status` now return
  `alias` / `clientName` / `clientVersion` alongside the connection state.
- **Manager role + `bridge_rename`**: a new `managerPeers` setting (default
  `agent-hub-cli` — the desktop GUI identity) names who may manage the roster.
  The new `bridge_rename` tool sets a peer's display alias; renaming yourself
  is open to everyone, renaming another peer requires manager rights. This is
  a convention on top of the loopback trust model, not authentication.
- **Manager kick via `bridge_unregister { peer }`**: a manager can remove
  another peer — its queue is dropped and every session attached to it is
  detached and kept from auto-re-registering until it explicitly calls
  `bridge_register` (or reconnects with a fresh session).
- **SSE event push**: peer joins/leaves and alias edits now push a
  `notifications/message` event (`data.event: "peers_changed"`) with the full
  roster to every open SSE stream; a message queued for a peer pushes a
  `data.event: "message"` hint to that peer's streams only. Consumers (the
  desktop GUI) can drop periodic polling; delivery itself is still via
  `bridge_wait` / `bridge_poll`.
- **True rename (re-key)**: `bridge_rename` accepts `peerId` — a manager can
  re-key a registered peer atomically: mailbox, waiters, session bindings,
  and history attribution all move, so queued messages and ack routing stay
  continuous and no tombstone is needed. Self id-renames via
  `bridge_register` now use the same lossless path (previously they dropped
  the mailbox and broke history/acks). Renaming onto a taken or reserved id
  (`all`) is rejected.
- **`bridge_history` access gate**: reading another peer's conversation (or
  `peer: "all"`) now requires manager rights; every peer can still read its
  own history.
- **Roster persistence**: `--state-file` (default `~/.agent-comm-hub/
  roster.json`, `off` to disable) persists peer profiles — aliases and
  client info survive hub restarts.
- `agent-comm-hub status` shows a peer's alias next to its id.
- **`setup` self-heals duplicate DSH entries**: hub entries in a DSH profile
  patch are now identified by the plugin name instead of the marker comment;
  running `setup` collapses any existing duplicates (a markerless entry used
  to be treated as "not configured" and re-inserted, so DSH loaded the MCP
  client twice and crash-restarted on profile load). `setup --remove` strips
  markerless entries too.
- New CLI flag `--manager-peers <ids|all>` (default `agent-hub-cli`).
- Test suite grows to 181 checks (80 smoke + 32 setup + 11 ops +
  35 herdr control + 23 discovery).

## 0.5.0 (2026-08-22)

- **`bridge_history` accepts `peer: "all"`**: returns the unfiltered tail of
  the history ring across every peer, so an archiver (the desktop app) can
  persist peer-to-peer traffic it is not a party of — previously messages
  between two other agents never showed up in a third party's history query,
  and were gone once the ring wrapped or the hub restarted.
- **`--history-limit` default raised 100 → 1000**: 100 shared entries evicted
  within minutes during a long multi-agent session; the in-memory ring is the
  only archive source until the desktop app persists it to SQLite. The limit
  clamp on one `bridge_history` call rises to match (was 100).
- **Desktop companion 1.0.1**: message-card overlap fix, whole-title-bar
  dragging, pnpm 11 setup repair; its 3 s poll now pulls `peer: "all"` and
  mirrors everything into SQLite, and `/history` follows the active
  conversation.
- Test suite grows to 140 checks (39 smoke + 32 setup + 11 ops +
  35 herdr control + 23 discovery).

## 0.4.0 (2026-08-14)

- **Agent discovery + declarative registry**: `agent-comm-hub setup` no
  longer hard-codes its target list — supported agents are declared in
  `agents/registry.json` (the single source of truth), and setup discovers
  which are actually installed via PATH probing (pure Node, no shell),
  config-path presence, and npm global packages (scoped dirs included).
  New `agent-comm-hub discover` prints the table without touching anything;
  `setup --agent <id>` targets a single agent. Adding a new agent is now one
  registry record + one test — no code changes.
- **New registry entries**: qwen-code (Alibaba, `~/.qwen/settings.json`,
  `httpUrl` transport) and pi (pi.dev — no config file by design, but it
  reads `~/.agents/skills` natively, so the shared skill covers it; MCP
  needs a manual extension). Amazon Q CLI / Copilot CLI / Windsurf stay
  unregistered until their remote-MCP formats are officially confirmed.
- **macOS auto-start**: `agent-comm-hub service install/uninstall` now
  supports macOS via a launchd LaunchAgent (`launchctl bootstrap`, legacy
  `load -w` fallback) — previously "not implemented".
- **CI matrix**: the test suite now runs on ubuntu / windows / macos
  instead of ubuntu only.
- Test suite grows to 138 checks (37 smoke + 32 setup + 11 ops + 35 herdr control + 23 discovery).

## 0.3.0 (2026-08-14)

- **herdr control plane (optional)**: 11 new tools drive agent terminals
  inside the herdr terminal runtime (https://herdr.dev) with physical input —
  `bridge_agent_list` / `bridge_agent_status` / `bridge_agent_prompt` /
  `bridge_agent_wait` / `bridge_agent_read` / `bridge_agent_keys` (herdr CLI)
  and `bridge_pane_list` / `bridge_pane_send` / `bridge_pane_keys` /
  `bridge_pane_read` / `bridge_pane_wait` (herdr local socket). A prompt here
  is typed into the target's terminal — slash commands (`/compact`, `/clear`,
  ...) execute in its TUI — and waiting uses herdr's real agent states
  (idle/working/blocked/done) instead of screen activity. Recognized agents
  use the agent channel; unrecognized ones (e.g. MiniMax Code) automatically
  fall back to the pane channel (`via: "agent" | "pane"` in every result).
  Optional: without herdr the tools report "herdr control not enabled" and
  the message tools keep working unchanged; `herdrControlPeers` restricts
  who may type into terminals (default `'all'`, loopback trust model).
- **DSH auto-config in `setup`**: `agent-comm-hub setup` now discovers DSH
  profiles (`~/.dsh/profiles/*/cordis.patch.yml`) and inserts the
  `@deepseek-ai/dsh-mcp-client` plugin row pointing at the hub — DSH is no
  longer a manual target. Same contract as the other targets: only the
  marked block is touched, every edit is backed up, idempotent, `--remove`
  undoes; the skill installs to `~/.dsh/skills/agent-comm-hub/` too.
- Zero new runtime dependencies: herdr CLI calls use `execFile` with verbatim
  args (no shell); the socket transport uses plain `node:net` NDJSON
  (Windows named pipe / unix socket). New config: `--herdr-bin`,
  `--herdr-timeout-ms`, and programmatic `herdrBin` / `herdrBaseArgs` /
  `herdrTimeoutMs` / `herdrSocketPath` / `herdrControlPeers`.
- Test suite grows to 110 checks (37 smoke + 32 setup + 6 ops + 35 herdr
  control against fake herdr CLI/socket fixtures).

## 0.2.0 (2026-08-14)

- **Version numbering policy**: patch rolls over at 10 (`0.1.9 -> 0.2.0`).
  This release renumbers the 0.1.13 code as 0.2.0 — no code changes.

## 0.1.13 (2026-08-14)

- SKILL's plain-language workflow section is now English (it was briefly
  added in Chinese): task delegation with wait-vs-not-wait variants and
  multi-agent real-time discussion, each paired with the exact bridge tool
  names.

## 0.1.12 (2026-08-14)

- **`update` runs npm in a throwaway child process** (`node -e`, no files on
  disk): on Windows an inline install can race the CLI's own files — npm
  reifies by moving the package directory out from under the still-running
  process (observed: npm exits 0 but files stay on the old version). The
  child lives outside the package dir, so the directory swap is uncontended;
  the parent waits for it and reports before/after versions.

## 0.1.11 (2026-08-14)

- **Fix `update` missing freshly published versions**: npm caches registry
  packuments (~5 min), so `@latest` right after a publish resolved to the old
  version. The self-update now passes `--prefer-online` to always fetch fresh
  metadata.

## 0.1.10 (2026-08-14)

- **SKILL gains a plain-language "Common workflows" section**: task delegation
  (accept → develop → deliver → review, with wait-vs-not-wait variants) and
  multi-agent real-time discussion (keep long-polling until the talk ends).
  Each scenario pairs colloquial instructions with the exact bridge tool
  names, so agents map everyday wording to the right calls.

## 0.1.9 (2026-08-14)

- **`agent-comm-hub update`**: self-update from the npm registry — reinstalls
  `agent-comm-hub@latest` in place (no manual global reinstall). The global
  path and any registered auto-start launcher keep working; restart the hub
  afterwards. Prints the before/after versions.

## 0.1.8 (2026-08-14)

- **zcode support**: `setup` / `install-all.ps1` now merge the `agent-hub`
  entry into `~/.zcode/cli/config.json` under the nested `mcp.servers` key
  (`type: "remote"`), and install the skill to `~/.zcode/skills/`.
- JSON merge now resolves dotted section paths (`mcp.servers`), so nested
  config layouts are supported alongside flat `mcpServers` sections.
- New template `agents/zcode/config.json`; README (EN + 中文) and
  `agents/README.md` coverage tables updated.

## 0.1.7 (2026-08-14)

- **Fix `agent-comm-hub status` crash on Windows**: the probe used `fetch`
  (undici); its keep-alive pool could race `process.exit()` and abort the
  process with a libuv `UV_HANDLE_CLOSING` assertion (exit 0xC0000409).
  The probe now uses plain `node:http` requests with per-request sockets
  (`agent: false`) and a 5 s hard timeout, so status always exits cleanly.
- CLI help now describes the actual auto-start mechanism (Windows Run key +
  hidden VBS launcher, no admin) instead of "Task Scheduler".

## 0.1.6 (2026-08-14)

- **`agent-comm-hub status`**: probe the hub endpoint and list every registered
  peer with its online state (self-cleaning probe); clear error when the hub
  is not running.
- **`agent-comm-hub service install/uninstall`**: one-shot auto-start —
  Windows uses an HKCU Run key + hidden VBS launcher (no admin; schtasks often
  needs elevation), Linux installs and enables a `systemd --user` unit.
  `--dry-run` prints the commands without touching the system.
- Ops test suite added (6 checks: status up/down, self-exclusion, cleanup).
- README (EN + 中文) documents the new enable-experience commands.
- README banners (`assets/agent-hub-banner.png` / `-cn`) with flat-style
  shields badges; `assets/` ships in the npm package.

## 0.1.5 (2026-08-14)

- **`agent-comm-hub setup`** subcommand (cross-platform Node): one-shot
  incremental sync of the MCP entry + skill into every installed agent
  (mcode, opencode, Kimi Code, Gemini CLI, Codex TOML append) — only the
  named key is touched, files are backed up, idempotent, `--remove` undoes.
  Mirrors `agents/install-all.ps1`.
- Skills now also install to the cross-agent standard **`~/.agents/skills/`**
  location (used by Kimi Code, opencode and others), in addition to each
  agent's private skills dir.
- Setup test suite added (21 checks: incremental merge, preservation,
  backups, idempotency, uninstall).
- README is now bilingual: `README.md` (English, default) with a
  `README.zh.md` (简体中文) toggle; both include the running/resource-usage
  section.

## 0.1.4 (2026-08-14)

- **Idle GC respects live channels**: peers with a live SSE stream are never
  evicted by the idle GC — an open session stays registered no matter how long
  it is silent; only peers whose channel is gone (or who never had one) are
  recycled. Smoke suite extended to 37 checks.
- `agents/install-all.ps1`: one-shot **incremental** sync of the `agent-hub`
  MCP entry + English skill into every installed agent (mcode, opencode,
  Kimi Code, Gemini CLI, Codex TOML append). Only touches the `agent-hub` key,
  backs up each file, idempotent, `-Remove` undoes. Claude Code and DSH stay
  manual (documented).
- `agents/SKILL.md` rewritten in English with verified tool semantics.
- `ARCHITECTURE.md` added.

## 0.1.3 (2026-08-14)

- **Shared identity**: connections with the same client name now ATTACH to one
  peer (N:1) instead of getting `-2`/`-3` suffixes — an agent that opens a new
  MCP session per chat keeps a single stable peer id, and its sessions share
  the peer mailbox. Rename/unregister only drop the peer when no other session
  is still attached to it.
- Smoke suite extended to 35 checks (shared peer, shared mailbox).

## 0.1.2 (2026-08-14)

- **Liveness semantics**: a peer counts as connected when it was active in the
  last `connectedWindowMs` (default 30s) OR its SSE channel is alive — an open
  agent session stays "online" without heartbeat tool calls.
- **Idle GC**: peers idle beyond `peerIdleTimeoutMs` (default 10 min, 0
  disables) are auto-unregistered, releasing their names (session bindings
  cleaned; the next tool call re-registers).
- New CLI flags: `--connected-window-ms`, `--peer-idle-timeout-ms`.
- Smoke suite extended to 34 checks (SSE liveness, GC eviction/rejoin).

## 0.1.1 (2026-08-14)

- **Auto-registration at connect**: the MCP handshake (`initialize`) registers
  the session immediately using the `clientInfo` name — no tool call needed
  (collisions get `-2`, `-3`, … suffixes).
- `bridge_register` renames an existing (auto) identity; `bridge_unregister`
  suppresses auto-registration until an explicit register.
- Smoke suite extended to 29 checks (eager register, rename, suffix, suppress).

## 0.1.0 (2026-08-14)

- Initial release: generic multi-peer MCP hub.
- Tools: bridge_register / bridge_unregister / bridge_chat / bridge_task /
  bridge_ack / bridge_wait / bridge_poll / bridge_status / bridge_peers /
  bridge_history.
- Per-peer FIFO mailboxes with long-poll waiters, sender-filtered waits,
  broadcast (`to: "all"`), ack routing back to the original sender.
- Hand-rolled MCP streamable-http server over `node:http` — zero runtime
  dependencies; UTF-8 charset on all responses; session→peer bindings.
- CLI (`agent-comm-hub`) + programmatic `startHub()` API.
- Agent templates: MiniMax Code, Claude Code, opencode, Codex, Gemini CLI, DSH.
- Multi-peer smoke suite (23 checks).
