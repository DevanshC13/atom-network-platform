# The certification console

> **Verified at:** alembic head `0001_baseline_schema`, commit `ad860d1` (plus this change).
> Runs on built-in mock data only. No backend endpoint is called.

The certification console is one place to run partner certification for a change.
You send the kit to partners, follow each partner's certification, decide on
failures and exceptions, and sign off. It is served at `/certification/new` and
listed in the sidebar under **Certification - new**. The existing certification
pages are still there, under **Certification (classic)**.

## Pages

| Page | Path | What it is for |
|---|---|---|
| Partner rollout | `/certification/new/rollout` | Per change: partners, the negotiation (requests and questions), the kit and its versions. **Communicate** sends a kit or a message to a chosen set of partners |
| Dashboard | `/certification/new` | Counts by stage, and what needs a decision now |
| Explorer | `/certification/new/explorer` | Banks and changes as lists. A row opens a certification (one change × one partner) in a tab |
| Certification | inside Explorer | Journey, test results by pack → group → case, transaction log, messages, A2A traffic, reports and sign-off |
| Messages | `/certification/new/messages` | Every conversation with a partner, across changes, with a waiting-on-you filter |
| Test cases | `/certification/new/test-cases` | The test-case catalogue, read-only |
| Activity | `/certification/new/activity` | What happened across all certifications, newest first |

Filters, the open tab and the open case live in the URL, so a link reproduces the
view. A role switcher in the header (operator, product owner, risk reviewer,
viewer) changes which actions are offered. Because the console runs on mock data,
the role is chosen there rather than taken from your login.

## Code layout

`frontend/src/pages/Certification/Console/`

| Folder / file | Contents |
|---|---|
| `New/` | The pages and their parts. `index.jsx` is the router and header |
| `common/` | Shared components: case inspector, conversation, dialogs, tables, theme |
| `common/{preview,rollout,conversation,explorer}Api.js` | **The data seam.** Every component imports data functions from these four files, never from `mock/` directly |
| `common/mock/` | The mock implementation behind those four files. It is in-memory and seeded, so the same names and numbers appear on every load |
| `common/previewMock.js` | The seeded sample data: 1,000 banks, about 3,000 certifications and a 2,795-case catalogue. The volume is deliberate, so list designs are judged at worst case |
| `common/source.js` | `LIVE` (always `false` today) and `isNotFound` |
| `common/terms.js` | What the deployment calls its certification body, from the `role.authority` label (see `frontend/src/strings.js`) |

## Wiring it to the backend

The four API files are where a live backend plugs in. Each function keeps its
name and its return shape. A live implementation replaces the mock function behind
the same name, and `LIVE` becomes true. Components already branch on `LIVE` where
live and mock differ: labels, and actions that have no backend yet.

Each screen needs its own read endpoint. Each action should call an existing
platform endpoint where one exists: ship kit, negotiation replies, setup approval,
triage, waivers and blockers. Nothing has been wired yet.
