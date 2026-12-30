# NOTES — decisions, gaps and things deliberately not built

Per `CLAUDE.md`: anything that felt missing is noted here rather than built unasked.

---

## Where the handoff documents disagree with each other

### 1. The worked figures in `CALCULATIONS.md` and `API.md` are not the seed's figures

`CALCULATIONS.md` §Step 5 shows a table with **160 Gramax at 53.92 m/garment**. Recomputed
from the seeded operations, 53.92 m/garment is **120 Surfilor** (the OL-4 loopers over 320 cm
plus the FL-2 upper looper over 194 cm). Gramax comes to 52.65.

`API.md`'s sample calculation payload shows `totalCones: 210` and `totalMetres: 1128441`.
Those are test vector 6's synthetic numbers (144.94 / 60.20 / 3.10), not the seed's.

`CALCULATIONS.md` says so itself: *"Recompute the full table from the seed at test time
rather than trusting these figures."* So the **twelve pinned vectors are the contract** and
they all pass. The seed's own answer for `STY-4471` at 12,000 pcs / 12% is pinned separately
in `threadCalculation.test.ts`:

| Thread | m/garment | + wastage | raw | cones |
|---|---|---|---|---|
| 120 Surfilor | 53.92 | 724,684.80 | 144.94 | **145** |
| 160 Gramax | 52.65 | 707,616.00 | 141.52 | **142** |
| 120 Epic | 0.50 | 6,746.88 | 1.35 | **4** |
| **Order total** | | **1,439,047.68 m** | | **291** |

Epic's own consumption rounds to 2 cones, but §"A cone feeds one position" below threads it
at four machine positions across the line (needle + bobbin on the lock stitch, needle +
bobbin on the bartack), so the threading floor lifts it to 4 and the order total to 291 — this
table originally showed the pre-threading-floor figures (2 and 289) and was never corrected
when that rule shipped.

If the intent was for the seed to produce 210, the seed data needs changing — not the
arithmetic. Flagging rather than guessing.

### 2. Looper labels: the prototype contradicts itself, the README wins

`prototype/Garment System.dc.html` labels any looper `LOOPER` on screen (line 1477) but uses
`UPPER LOOPER` / `LOWER LOOPER` when the machine has both on the printed sheet (line 1498).
`CALCULATIONS.md` rule 3 states the "machine has both" rule and says *"Implement this once
… and use it for both the screen and the snapshot rows."* README wins, so both paths use the
hasBoth rule. On the seeded data this changes nothing visible: OL-4's two loopers always
carry the same thread and therefore collapse to one `LOOPER` entry anyway.

### 3. There is no documented way to create a **Draft** order

`DATA_MODEL.md` gives `coneorders.status` the default `'Pending approval'`, and `API.md`'s
`POST /orders` body has no status field. But `POST /orders/:id/submit` exists for
`Draft → Pending approval`. As specified, that endpoint can only ever act on the seeded
`TCO-0153`. Implemented exactly as documented; **not** extended with a `status` field on the
create body. If project managers should be able to park a draft, that field is the change.

---

## Implementation decisions worth knowing

### Zod parsing lives in the controllers

`API.md` says "every body and query parsed by zod in middleware"; `CLAUDE.md` §Server says
"controllers (zod parse, HTTP shape)". The controllers parse, which keeps the inferred types
flowing into the services with no casts. The `ZodError` still reaches the one error
middleware and leaves as the documented `422 VALIDATION_FAILED` envelope either way.

### Validation copy fires on missing *and* empty fields

Zod's default message for an absent key is `"Required"`, which would leak past the README's
final copy. `schemas/common.schema.ts` exports `requiredString` / `requiredNumber`, which set
`required_error` and `invalid_type_error` to the same sentence as the `.min()` message. The
new-garment messages are also declared in the README's documented order, because zod reports
issues in schema key order and the client shows one at a time.

### Transactions need a replica set

`utils/transaction.ts` probes once. On a replica set (Atlas, or a local single-node replica
set) reorder / duplicate / order creation / cascade delete are genuinely atomic. On a plain
standalone `mongod`, MongoDB refuses the transaction *before any write is applied*; the
helper logs a warning and replays the callback without a session. The integration suite runs
against an in-memory single-node replica set, so the transactional paths are exercised for
real.

### `operationMetres` counts every position, assigned or not

It is what the machine consumes at that seam length, which is what the expanded panel's
"m per garment" column and "Operation total" line show. The thread roll-up only counts
positions that actually carry a thread — an unassigned position contributes nothing and
makes the operation incomplete. Both behaviours match the prototype and are covered by
vector 7.

### `ORDER_TOTAL` lines do not sum to the total

By design. Per-thread `cones` is always `ceil` of that thread's own raw count — you cannot
buy a fraction of a cone of one specific thread. Only `totalCones` follows the mode. That
difference (210 vs 209 in vector 6) is the reason the mode is stored on the order and
printed on the sheet.

### A float guard at the cone ceiling

`Math.ceil(raw - 1e-9)`. Intermediate metres are never rounded, but without this a raw count
of exactly 1 can arrive as `1.0000000000000002` and buy a second cone. 1e-9 of a cone is
about five micrometres of thread.

### `approvedBy` also records the rejecter

`DATA_MODEL.md` gives the order one decision actor. Rejection writes the same
`approvedBy` / `approvedByName` / `approvedAt` fields; the status tells the sheet whether to
read "Approved by" or "Rejected by". Matches the prototype's seeded `TCO-0136`.

### A garment status is a workflow, not a field

`DATA_MODEL.md` gives `garments.status` three values but no rule for moving between them.
It now moves the way a cone order does: `GARMENT_TRANSITIONS` in `constants/domain.ts` is the
only statement of what a status may become, `POST /garments/:id/approve` and
`POST /garments/:id/status` are the only ways to move one, and both carry
`requirePermission('approve')` — the existing seventh key, not an eighth. Approving records
`approvedBy` / `approvedByName` / `approvedAt`; reopening clears all three together.

`status` was therefore **removed from `PATCH /garments/:id`**. Leaving it would have given
anyone with `info` a second, unguarded way to approve a style, and one that wrote no approval
record — the two paths could disagree, which is the thing this repository is built to prevent.
Creation still accepts a status, unchanged: a style may be entered as already approved, and it
then carries no approval record until someone approves it. The seeded `STY-4471` has one
because the seed writes it explicitly (R. Fernando, 15 Aug 2026), the same way a seeded order
carries its decision date. No screen sent `status` on a patch, so the client needed nothing
beyond the mirror. If styles ever need importing with their approvers, that is a create-body
field, not a patch.

### `threadSummary` is empty when no machine type is selected

The prototype renders the string `"No machine type selected"`. That is UI copy, so the API
returns `''` and the client supplies the sentence.

### Fields added beyond `API.md`

Additive only — nothing documented was dropped. Mirror them in `client/src/api/types.ts`:

| Endpoint | Extra | Why |
|---|---|---|
| `GET /users` | `roleLabel`, `active` | the role select and the removal guard |
| `GET /role-permissions` | `roleLabel`, `userCount` | the matrix header shows user counts per group |
| `GET /threads` | `active` | `active: false` is the alternative to deleting an in-use thread |
| `GET /machine-types` | `active` | same |
| calculation `machineTypesUsed[]` | `code` | the legend under the operations heading is by code |
| `GET /orders` | `page`, `limit` | the query accepts them, so the response echoes them |
| order `lines[]` | `rawCones` | the sheet shows the working, and it must match the screen |
| `GET /orders/:id` | `maxCells` | the printed table's THREAD VARIETY column count |
| `POST /garments` | `operationsCopied` | the success notice says "with n operations copied" |
| `POST /garments/:id/duplicate` | `operationsCopied`, `sourceStyleNumber` | the duplication notice |
| `GET /garments/:id/operations` | `machineTypeName/Code/Colour`, `positions[]` | so the expanded panel needs no extra call, as `API.md` requires |
| `GET /garments/:id` | `approvedBy`, `approvedByName`, `approvedAt` | the style's approval record — the sub-header reads "Approved by <name> · <date>" |
| `GET /garments` | `approvedByName` | the library shows the approver without a second call |

### Pagination

**Every list endpoint pages, in one envelope** — `{ items, total, page, limit }`:
`/garments`, `/threads`, `/machine-types`, `/fabrics`, `/users`, `/orders`. Default
`limit` is 25, capped at 200 (over the cap is a `422`); `?q=` searches server-side on each.
`/garments` adds `operationTotal` so the header can read "<n> styles · <n> operations" for the
whole filter rather than the page; `/orders` adds its `counts` and `totals` as before.

This closes README §"Known prototype shortcuts" 7. The 200 cap exists so the screens that
genuinely need a whole set — the thread and machine selects on an operation, the fabric picker
on the new-garment screen, the copy-operations-from select — can ask for it in one request
instead of walking pages.

Costing is scoped to the page: `listGarments` only loads operations for the garments it is
about to return, so the work no longer grows with the size of the library.

---

## Not built in phase 1 (per `CLAUDE.md`)

No PDF service, file uploads, notifications, audit log, soft-delete UI, i18n, mobile layout,
CI, Docker or deployment configuration. No `git init` — the repositories are yours to create.

Also deliberately absent, and worth a ticket when they matter:

- **Consumption-ratio history.** Changing a ratio silently changes every past calculation on
  that machine type. Orders are snapshots so existing paper is safe, but there is no record
  of who changed a ratio or when. `DATA_MODEL.md` names this as a future audit requirement.
- **Replacing a machine type's whole `positions` array** mints new position ids, so every
  operation on that machine loses its thread map. The service does this deliberately and
  clears the maps rather than leaving dangling keys. The single-position ratio endpoint
  (`PATCH /machine-types/:id/positions/:positionId`), which the UI actually uses, does not.
- **Rate limiting** is on `POST /auth/login` only.

## A cone feeds one position — the threading floor

`CALCULATIONS.md` defines cones purely as consumption: `cones = ceil(metres ÷ coneYield)`.
That is incomplete, and the factory corrected it.

**A cone can only feed one position at a time.** A Double Needle Flatlock running 120 Epic on
both needles needs **two cones of Epic standing on the machine**, even when the whole job
consumes a third of one cone. The order has to cover the threads that are physically mounted,
not just the thread that gets used up.

So each thread now carries a second requirement:

```
threadingCones = Σ position.count, over every distinct machine slot carrying that thread
cones          = max(ceil(metresWithWastage ÷ coneYieldM), threadingCones)
```

The style is sewn in **continuous flow** — every machine on the line is threaded at the same
time — so the floor is the *sum* of the position slots across the line, not the largest single
machine. Two different machines each running Epic on two needles is four cones, not two.

**But a machine is counted once, however many operations run on it.** A sequence re-uses the
same machine constantly: four of STY-4471's twelve operations are on the one Four Thread
Overlock, and operations 5 and 6 are both on the one lock stitch. That is the same machine
being used again, not four overlocks standing on the line, so its cones are counted once.
Counting per operation inflated the order for every repeated machine — the seeded style's
Epic asked for 6 cones where the line only mounts 4.

The dedupe key is the position id, which belongs to exactly one machine type, and the set is
kept per thread. So the same machine **re-threaded** with a different thread at that position
in a later operation is counted again: one cone still feeds one position, and Gramax cannot
be fed from Epic's cone.

The factory's worked example, which is pinned as a test:

| Thread | Consumption | Threaded at | Cones |
|---|---|---|---|
| 120 Epic | 896 m = 0.36 cones | 2 needles | **2** |
| 120 Gramax | 717 m = 0.29 cones | 1 upper looper | **1** |
| 120 Surfilor | 717 m = 0.29 cones | 1 lower looper | **1** |

Four cones on one machine, from a job that consumes less than one.

### What this does and does not change

- **Long runs are unaffected.** Consumption is almost always the larger number; the floor only
  binds on samples and short runs, which is exactly where the old figure was wrong.
- **`applyRounding` takes the floor as an optional third argument**, defaulting to none, so
  every pure-arithmetic vector in `CALCULATIONS.md` still asserts exactly what it did.
- **`PER_THREAD_PLUS_SAFETY`** adds its spare cone on top of whichever requirement won.
- **`ORDER_TOTAL`** may pool interchangeable threads, but its total can never fall below the
  number of cones standing on the line.
- **A seam length of zero contributes nothing.** An operation with no seam length has not been
  filled in — the screen shows "must be > 0" — and a machine that sews nothing is not on the
  line. Without that guard an empty draft row would demand a cone order. This is what keeps
  test vector 9 ("zero seam length yields 0 metres") at zero cones.
- **Consumption is not deduped.** Only the threading floor counts a machine once. Every
  operation's metres are still summed, repeated machine or not — a machine sewing five seams
  eats five seams' worth of thread.
- **Existing order snapshots are untouched.** They are frozen by design; `threadingCones`
  defaults to 0 on records written before this rule existed.

The thread-requirement table says which rule decided each number, because
`0.09 → 2 cones` looks like an arithmetic bug otherwise:

```
5 m ÷ 50 m = 0.09 → 2 cones · 2 positions threaded at once
```

---

## CR-GOTC-01

Three requirements, one change request: **R4** puts colour in the style instead of the
thread library; **R1** lets a needle, looper or spreader run two threads instead of one;
**R5** adds a machine-setup view (cones to mount) alongside the existing purchase view (cones
to buy). `src/domain/threadCalculation.ts` is still the one place that does the arithmetic —
see the module's own doc comments for the mechanics (`colourAt`, `threadsPerPosition`,
`rollUpByThread`, `machineSetup`) and README.md §"The calculation" for the summary.

### What changed, and why

- **Colour moved off the thread library and onto the operation.** The old model put a thread
  entry's colour on the thread itself, so "160 Gramax in White" and "160 Gramax in C9573"
  were two separate library rows with the same ticket, brand, composition and cone yield —
  genuinely the same spool, stocked twice. R4 makes colour a property of *where a thread is
  used*: one `colourCode` per operation, optionally overridden per position. Everything that
  used to group purely by thread now groups by `(threadId, colour)`, because two shades of
  one thread are still two different cones to buy and two different cones to mount.
- **An operation can have a thread but no colour.** Deliberately allowed — R4 says a position
  with a thread and no colour still contributes metres (grouped under colour `''`), it is
  just incomplete. This is why completeness is now three numbers
  (`noMachineType`, `positionsWithoutThread`, `positionsWithoutColour`) rather than one
  boolean; `isOperationComplete` is still the boolean, built on top.
- **`threadsPerPosition` multiplies, it does not add a position.** Running two threads through
  one needle is not the same as having two needles: it doubles what that needle consumes
  (R1), and it doubles the cones that needle's slot needs mounted, but it is still one
  machine slot for the threading-floor "counted once" rule. That rule itself generalised from
  "keep the slot's count" to "keep the slot's maximum count × threadsPerPosition", because the
  same position can now show up at 1 thread in one operation and 2 in another.
- **Machine setup is a new question, not a rename of the threading floor.** The threading
  floor (`ThreadRollupEntry.threadingCones`) answers "how many cones of this thread/colour
  must the order buy, at minimum, so every machine on the line can be threaded at once" — a
  purchasing question. `machineSetup` answers "what do I physically mount on which machine,
  and in what order" — a shop-floor question. `SAMPLE_ROOM` mode's totals equal the threading
  floor by construction (both are "one of each machine type, cones added once per distinct
  layout"), which is asserted directly in the test vectors and the API test rather than left
  to coincidence.

### The pinned test vectors

`src/domain/threadCalculation.test.ts` vectors 13–24 are the CR's own worked examples
(two-thread metres, the max rule on a re-used slot, splitting one thread's cones across two
shades, the customer's worked machine-setup example growing from 6 to 10 to 13 cones as
operations are added, and `PRODUCTION_LINE` scaling by `machines`). They were supplied
pre-verified; where this implementation's first draft disagreed with one, the implementation
was the thing that was wrong, not the vector.

### The migration

`threads` moves from a unique `{ brand, ticket, colour }` index to `{ brand, ticket,
composition, coneYieldM }`, which can collapse existing rows that only differed by colour.
`src/migrations/cr01-thread-colour.ts` (`npm run migrate:cr01`) does the one-time move: group
the existing threads by the new key, keep one survivor per group (most operations using it,
oldest on a tie), rewrite every operation that pointed at a merged thread onto the survivor,
and set that operation's `colourCode` from whichever colour sat on the most positions
(ties go to the NEEDLE position, then to whichever position sorts first). Positions whose old
colour lost the tie become `colourOverrides` instead. Unit-price disagreements within a merged
group are reported, not resolved — the survivor keeps its own price and a human decides
whether that is still right. Cone orders are snapshots and are never touched.

**Deploy procedure:**

1. Back up the database (or at least the `threads` and `operations` collections).
2. `npm run migrate:cr01 -- --dry-run` and read the report — group and merge counts, how many
   operations will change, and any price conflicts.
3. Run it for real: `npm run migrate:cr01`.
4. Deploy this build.

**Order matters: the migration must run before this server build is deployed**, not after.
The old unique index (`brand_1_ticket_1_colour_1`) has to be dropped — which only the
migration does — before any code that no longer declares a `colour` field on `Thread` tries
to create a second thread with the same brand/ticket/composition/coneYieldM but a different
colour; against the old index that is perfectly legal (different colour, different document),
against the model's new validation there is no colour field left to make it legal. Running
the server build first would mean every write by `threadsPerPosition`-era code is checked
against an index the migration has not retired yet.

### Import (R2) — `GET .../operations/template`, `POST .../operations/import`

**Parsing happens in the browser, not here.** `read-excel-file` (client-side) turns the
uploaded workbook into plain JSON rows of strings; this server never opens an uploaded file,
so `exceljs` is only ever used to *write* the template the browser starts from
(`operation-template.service.ts`). That keeps the one `CLAUDE.md` rule about no file uploads
true in spirit — nothing arrives here as a file, only as a body `express.json()` already
parses — while still getting a real Excel workbook, with dropdowns and folded columns, in the
user's hands.

**The server is still the only validator.** The client reads cells and converts them to
strings; it does not decide whether a machine type exists, whether a thread is active, or
whether a colour code is shaped correctly. Every rule in CR01-CONTRACT's Import section —
the machine-type and thread lookups, the colour regex, the 1/2 threads rule, the bobbin
exception — runs once, in `operation-import.service.ts`, the same way whether the caller is
previewing (`dryRun: true`) or committing. A dry run never writes; a commit with even one
problem writes nothing either — `POST .../operations/import` is all-or-nothing, the same
guarantee `withTransaction` already gives reorder, duplicate and cascade delete elsewhere in
this file, so a half-imported sheet can never sit next to the garment's existing operations.

**The 300-row cap is a zod rule, not a service one** — `rows` is bounded `1..300` on the body
schema itself (`operation-import.schema.ts`), so an oversized sheet is refused before a single
cell is looked at, as the ordinary `422 VALIDATION_FAILED` envelope rather than the
`{ problems, summary }` shape a too-large-but-otherwise-normal sheet gets.

**300 rows comfortably fit under the existing 1 MB `express.json()` limit** (`app.ts`) — no
route-specific override was needed. A deliberately heavy synthetic row (a notes field, five
populated positions, long thread labels) measured at ~597 bytes; 300 of them stringify to
about 0.17 MB, under a fifth of the cap. A sheet that did try to push past 1 MB would already
have failed the 300-row cap first in every realistic case, since the two limits are nowhere
near each other.

---

## CR-GOTC-02

Three requirements from the factory, one change request:

1. *"Every tab including data need delete access for admin only. Garment, cone order, thread,
   machine type and fabric."*
2. *"We ordered thread need library for future view. All order quantity and end of the operation
   available thread quantity visible data sheet."*
3. *"One PLM document export and fill data automatically"* — with the PLM operation-breakdown
   layout supplied as "the format we need to use for upload".

### R1 — deletes are Admin only

- **A role check, not an eighth permission key.** `requireAdmin` (`auth.middleware.ts`) compares
  the caller's role to `DELETE_ROLE`. A matrix key would be one checkbox on the Roles screen away
  from "admin only" no longer being true. The client mirrors it with `useDeleteGate`.
- **Who may delete changed; what may be deleted mostly did not.** A thread, machine type or
  fabric still in use is refused with `IN_USE`, admin or not: deleting one would orphan the
  operations or garments that point at it and silently change their cone counts.
- **Two rules were relaxed, because they existed to stop the wrong person, not to protect data:**
  a cone order can now be deleted at any status (it was Draft only), and deleting a garment now
  takes its operations and *every* one of its orders, in one transaction (it used to refuse while
  any order was past Draft). The client says what goes with it before it asks, including that an
  Ordered or Completed order's cones leave the thread stock register.
- Deleting an operation is unchanged (`operations`): it is editing a breakdown, not one of the
  five tabs.

### R2 — the thread stock register

Read as: a library of every thread that has been **bought**, how much of it, and how much was
**left at the end** of each production run, so a future order can see it.

- **`Completed` follows `Ordered`.** "Production complete" on an Ordered order records the cones
  left per order line (`remainingCones`) and who counted them. A count can be corrected later
  (`PATCH /orders/:id/remaining`) without reopening the order. Counts may be fractional — a
  part-used cone is counted as part — and can never exceed the line's own cones.
- **Nothing is stored for the register.** `GET /thread-stock` derives it from the order
  snapshots on every read, so it can never disagree with the sheets those orders printed. The
  sums live in `rollUpThreadStock` (`domain/threadCalculation.ts`), with their own tests.
- **"Available at end" is a sum of counts, not a live inventory.** GOTC does not yet record
  left-over cones being *issued* to a later style, so available stock only grows (or shrinks
  when an order is deleted or recounted). Worth a ticket when the stores want GOTC to be the
  stock book: an "issue from stock" movement against a new order would close the loop.
- **Metres available** is `cones left × cone yield`, an upper bound: a part-used cone is
  counted, not weighed.
- **Counting from the stock screen** (factory feedback, 11 Dec): the register needed its own
  way in — "there is no option to fill used and available at end". `PATCH
  /orders/:id/line-count` counts one order line at a time, as cones **used** or cones **left**,
  whichever the store knows; `splitLineCount` works out the other so the client never subtracts
  cones. An Ordered order completes itself when its last line is counted, so "Production
  complete" on the order and counting line by line on the stock screen end in the same place.

### R3 — the PLM operation breakdown, in and out

Read as both directions, since the request says "export" and supplies an upload format: the
PLM export is uploaded as it is and fills the operations; and GOTC exports a garment's
operations back out in the same layout.

**Import** (`plm-import.service.ts`). Same contract as the GOTC template import — the browser
sends cell text matched to columns by header, the server decides, a dry run never writes, a
commit is all-or-nothing. What differs:

- **Sections.** A row with text in the first column and nothing else is a heading ("SLEEVE").
  The PLM restarts its sequence under each heading; GOTC numbers the whole breakdown 1..n in
  sheet order and keeps the heading on each operation as `section`. A bare number with nothing
  beside it (the PLM leaves unused numbered rows) is skipped silently.
- **Rows that sew nothing** — machine code MANUAL, IRON…, PRESS…, HAND…, FUSING…, or none —
  use no thread, so they are left out and listed in the preview. They never block. A new
  non-sewing code goes on `NON_SEWING_CODE` in the service.
- **An unknown machine code blocks the sheet.** The machine type decides every position and
  consumption ratio; nothing sensible can be guessed. The preview names the code so it can be
  added under Machine types once — every later sheet then imports. Codes match exactly (case
  ignored): `2FLCB-L` is not `2FLCB`.
- **Three thread columns, five positions.** Needle → NEEDLE. The PLM's "bobbin" thread is the
  under thread → BOBBIN, else LOWER_LOOPER. Its "spreader" thread is the cover thread →
  SPREADER, else UPPER_LOOPER, else a still-free LOWER_LOOPER (how the factory writes a DNCS).
  A thread with no position left on the machine is reported, not used.
- **Thread text is matched without guessing** (`matchPlmThread`): the exact GOTC label; else a
  bare ticket when exactly one thread has it; else the library brand inside the text (spacing
  and punctuation ignored, so "SEAM SOFT 160" finds Seamsoft), narrowed by any ticket in it —
  "TEX 27" is a size, not a ticket. A ticket the library does not stock for that brand is a
  miss: "ASTRA 90" never becomes Astra 120. A miss leaves the position unassigned and is listed
  in the preview; the rest of the sheet still imports. **Not built:** a per-thread list of PLM
  aliases ("GRAMEX HL" → Gramax). Today the fix is to name the library brand the way the PLM
  spells it.
- **No seam length, no colour in the PLM.** The cone calculation needs both. A sheet-wide colour
  code is entered on the import panel; an optional `Colour Code` column overrides it per row, and
  an optional `Seam Length (cm)` column fills seam lengths. Without one, operations import at
  seam length 0 — which orders no thread — and the preview says so.
- **The rest of the PLM row is kept as text** on `operation.plm` (stitch count, needle, foot,
  attachment …) and shown in the operation's thread panel. `Comment` becomes the operation's
  notes. GOTC does no arithmetic on any of it; `Machine Conversion` is stored, not used.

**Export** (`plm-export.service.ts`). The same columns, a heading row per section, sequence
restarting under each. A thread column holds the exact GOTC label of the assigned thread, so
the export re-imports to the same assignments (pinned in `cr02.test.ts`); an unassigned
position keeps the PLM's original text. Rows the import left out (pressing, finishing) were
never operations in GOTC, so they are not in the export. **Not built:** editing an operation's
section on screen — it comes from the sheet.

---

## CR-GOTC-03

Two requirements from the factory, 15 Dec 2026:

1. *"Make new tab for add Tex count in Thread."*
2. *"Auto generate thread cone order list just entered data. No need to wait all tab fulfil.
   Please create with available data."*

### R1 — the Tex counts tab

Read as: a new master-data tab holding the factory's Tex sizes, and a Tex count on each thread
library entry chosen from that list. A free number on the thread would have met "Tex count in
Thread" but not "new tab".

- **Tex is direct weight** — grams per 1,000 m, so a higher Tex is a heavier thread, the
  opposite way round from ticket. Both are kept: the library is keyed by ticket, the PLM sheets
  speak Tex. GOTC does not convert one into the other; the relationship depends on the fibre,
  so any conversion would be a guess.
- **Whole numbers, 1–1000, one entry per size.** Commercial sewing threads are sold in whole
  Tex sizes, and `<Num>` prints integers.
- **Not part of a thread's identity.** The unique index stays brand + ticket + composition +
  cone yield. Setting a Tex size describes a thread; it does not make it a different one.
- **No arithmetic.** Tex rides through `buildCalculation` onto `CalculationThread.tex` and is
  frozen onto each order line, exactly like brand and ticket. It never touches a metre or a cone.
- **Shaped like the fabric library**: `usedOn` lists the threads set to each size, a size in use
  cannot be deleted (`IN_USE`), and every delete is Admin only (CR-GOTC-02 R1). Writes need
  `master`, like threads and machine types.
- **The PLM importer now uses it.** CR-GOTC-02 R3 left "COATS ASTRA TEX 27" unmatched whenever
  two Astras were in the library. When brand and ticket still leave several threads, a Tex size
  in the cell now picks the one set to that size. A thread with no Tex count set is never
  assumed to be it, so every sheet that matched before matches the same way.
- **Not built:** Tex on the thread stock register rows, and a Tex select on the inline
  new-thread form on an operation — set it in the thread library afterwards.
- **No seeded Tex counts.** The seed's Tex sizes would be invented data; the list starts empty.

### R2 — a cone order from the data entered so far

Read as: the **Create thread cone order** button must not be refused while operations are still
being filled in; it should order whatever has been entered.

- **What changed.** `canCreateOrder` meant "every operation complete". It now means "there is at
  least one cone to buy". `POST /orders` orders the threads already assigned. An unassigned
  position contributes nothing, exactly as it always did in the calculation; nothing is guessed
  for it. A thread whose positions have no colour yet is still bought, grouped under colour `''`.
- **The order says what it left out.** The operations that were not complete are frozen onto
  the order as `incompleteOperations` (sequence, name, and the three completeness counts). The
  sheet prints "PARTIAL · n OF m OPERATIONS INCOMPLETE" and a NOT YET ON THIS ORDER block, and
  the register shows a `partial` chip, so an approver cannot mistake a partial order for the
  whole style. Without this, removing the block would have made a short order look complete.
- **The status flow is unchanged.** A partial order is created `Pending approval` like any
  other. It is a snapshot, so completing the breakdown later does not grow it — create another
  order for the rest, or delete this one and re-create it.
- **Only one refusal is left**: `409 NOTHING_TO_ORDER` — no operations, or no thread on any
  operation that has a seam length. `INCOMPLETE_OPERATIONS` is gone: nothing raises it.
- **A schema bug this surfaced.** `lines.colour` was `required: true`. Mongoose's required check
  refuses an empty string, so the first order carrying a no-colour line would have failed with a
  validation error. It is now `default: ''`.
- **Not built:** regenerating an existing order in place as the breakdown fills in. Orders are
  snapshots by design, and a TCO code that changes its lines after approval is the thing this
  repository is built to prevent. If draft orders should keep refreshing until they are
  submitted, that is a `Draft`-only "refresh from garment" action — worth a ticket.

---

## CR-GOTC-04

Five requirements from the factory, 20 Dec 2026:

1. *"Operation breakdown auto generate document create as sample room and production line.
   With two option."*
2. *"Create thread cone order auto generate document create as sample room and production line.
   With two option."*
3. *"After garment information and fabric, before operation, add new description box to
   'Threads matching requirements'. It is a manual entry space. Give access to delete after
   save the style."*
4. *"Give access to after create garment add new fabric."*
5. *"Only show include operations according to the style in production line. Do not display
   all machines."* — with a screenshot of the legend beside the operations heading.

### R1 / R2 — the sample room or the production line

Read as: the two modes CR-GOTC-01 R5 put on the garment screen's Machine setup section now
decide the two documents GOTC generates. Both buttons ask "sample room or production line?"
before they generate anything.

- **The mode decides one thing: the threading floor.** `SAMPLE_ROOM` is one machine of each
  type, each counted once however many operations use it — exactly the floor every order has
  been built on since "a cone feeds one position". `PRODUCTION_LINE` is every operation on its
  own `machines`, so STY-4471's operations 5 and 6 are two lock stitches and Epic needs 6 cones
  on the line, not 4 (`setupMode` on `buildCalculation`; the floor is
  `machineSetup.productionLine.lines` per `(thread, colour)`). **No metre moves** — consumption
  is the same however many machines sew it.
- **The production line floor is never below the sample room's**, so the mode can only add
  cones: each operation mounts at least what its slot needed in the sample room. On long runs
  consumption still wins everywhere but the thinnest threads — STY-4471 at 12,000 pcs is 291
  cones for the sample room's floor and **293** for the line's, Epic being the only line that
  moves. Pinned in `cr04.test.ts`.
- **The quantity is the caller's, not the mode's.** A sample room order is for the pieces the
  sample room will sew — the panel asks, defaulting to 1 — and its cones are then almost
  entirely the cones to mount (17 on STY-4471). A production line order is for the style's
  order quantity. The server does not tie the two together: `POST /orders` still takes any
  `quantity` with either mode.
- **Absent means `SAMPLE_ROOM`.** `POST /orders` and `GET .../calculation` without a mode
  behave exactly as before, so every existing caller, figure and test is unchanged. Orders made
  before CR-GOTC-04 have `setupMode: null` — not back-filled, because "sample room" would be a
  guess about an order that was usually for bulk — and their sheets print no mode.
- **A production line order freezes each operation's machines** (`rows[].machines`) and prints
  them, because they are what made its floor. Older rows read as 1.
- **The breakdown's MACHINES blocks count a machine before its seam is measured.**
  `allocateMachines` counts every operation with a machine type; the cones to mount still wait
  for a seam length, as the threading floor always has. A PLM sheet imports with no seam
  lengths at all, and a breakdown that listed no machines for it would be wrong.

**Decided by the factory, 21 Dec — the garment's thread requirement is the production line's.**
This shipped with the garment screen's headline ("Cones to order", the thread requirement
table) still on the sample room floor at the order quantity, flagged as an open question,
because a production line order of the same style can be a few cones higher (291 vs 293 on the
seed). The factory answered: *"Thread requirement 4 remove and replace it to Production Thread
Requirement (this column include Production line — machine per operation thread
requirement)."* So:

- The garment screen asks for `setupMode=PRODUCTION_LINE`: the section is now **Production
  thread requirement**, "Cones to order" reads 293 on the seed, and the production line order
  is exactly that figure.
- `GET /garments` costs each style in `PRODUCTION_LINE` too, so the library's cone column and
  the garment screen agree (pinned in `cr04.test.ts`).
- **The API defaults did not move.** `GET .../calculation` and `POST /orders` without a mode are
  still the sample room floor, so every existing caller and pinned figure (291 in the domain and
  API tests) is untouched; the screens ask for what they show. A sample room order is still
  made from its own card, at its own pieces.

**Not built:** a sample room with two machines of one type (the sample room is always one of
each); a rounding-mode choice on the panel (orders are still `PER_THREAD`, as before).

### R3 — threads matching requirements

- **A field on the style**, `threadMatchingRequirements`, free text up to 2,000 characters,
  written with `info` like the rest of the garment information. It can be entered on the
  new-garment screen and edited, or deleted, on the garment screen once the style is saved.
  **Deleting clears it to `''`** — there is no separate record to remove.
- **Not Admin-only.** CR-GOTC-02 R1 made deleting a *record* — a garment, an order, a thread —
  an admin's decision. This is a field anyone with `info` can already empty by editing it, so
  an Admin-only delete button would guard nothing.
- **Both documents print it**, where the garment screen has it: under the sheet's head, before
  the operations. **A cone order freezes it** with everything else, so deleting or rewording
  it on the style never changes an order already raised. Duplicating a style copies it.

### R4 — fabrics after the style is created

- **`PATCH /garments/:id/fabrics`**, the style's whole fabric list, under the **`fabrics`**
  permission. The Roles screen has always described that permission as "Library CRUD and part
  assignment", but assigning parts on an existing style was only possible through
  `PATCH /garments/:id`, which needs `info` — so the fabric technician could not do the one job
  the matrix gives them. A separate route keeps `PATCH /garments/:id` exactly as it was.
- **The rules are creation's**, through the same `resolveFabrics`: at least one fabric, each
  once, each with at least one part, every fabric real.
- **Removing a fabric from a style is not a CR-GOTC-02 delete.** The fabric stays in the
  library; only its parts on that style go. The screen keeps at least one.

### R5 — the operations legend

Client only: the legend beside the operations heading lists the machine types this style's
operations use (`calculation.machineTypesUsed`, in sequence order) instead of the whole
library. Every operation's machine select still offers the whole library.

---

## CR-GOTC-05

From the factory, 21 Dec 2026: *"Add tab for thread stock style like colour, orders … etc."*

Read as: tabs on the thread stock screen that show the same stock grouped other ways — **by
colour, by style and by order** — beside the register as it was (one row per thread and colour,
now the "By thread" tab). "Etc." was not taken further: brand and Tex are already readable on
the By thread rows, and a tab per field would only repeat them.

- **One set of lines, four ways to read it.** `loadStockLines` reads every line of every Ordered
  or Completed order once; `GET /thread-stock` groups them by thread and colour as before, and
  `GET /thread-stock/groups?by=` by colour, style or order. Each line sits in exactly one group
  of each grouping, and each group's figures are `rollUpThreadStock` over its own lines — the
  same domain function — so **every tab adds up to the same cones**. Pinned in `cr05.test.ts`.
- **By style groups by garment, not by the frozen style number.** A style renamed between two
  orders is still one style, shown under its newest number. A deleted garment takes its orders
  with it (CR-GOTC-02 R1), so no group is ever left without one.
- **Search picks groups and never changes their figures**, as it already picked rows on the
  register: a group shows, whole, when its own name or any of its lines matches. Searching
  "Epic" on By colour lists the colours Epic was bought in — with every thread in them — rather
  than re-adding the colour's cones from its Epic lines alone.
- **Lines carry what a count needs** (`orderId`, `threadId`, `colour`), so a line is counted from
  any tab through the existing `PATCH /orders/:id/line-count`. No new write.
- **Order.** Colours alphabetically with "no colour yet" last; styles by style number; orders
  newest first, like the order register. Lines in a group: newest order first.
- `GET /thread-stock` is unchanged, response and behaviour; the CR-GOTC-02 tests still pin it.

## CR-GOTC-06

From the factory, 30 Dec 2026 (WhatsApp, with two cropped pictures of the format):

1. *"wanna new tab in planning section - garment thread summary … purpose quick identify all
   thread variations used in garment. want to analyze suddenly for change."*
2. *"Thread name change 90 Astra to Astra 90."*
3. *"purchase summary change to this structure."*
4. *"style vise in planning - garment thread summary section want auto generate excel sheet for
   get summary as output."*

**The format.** The picture shows `BODY PART | THREAD | TICKET | TEX | COMPOSITION | COLOUR |
TOTA…` and is cut there. Those are the purchase summary's own columns with BODY PART in front, so
the rest is read as the purchase summary's own: TOTAL METRES and CONES. **Confirm with the
factory** that nothing else stood right of the cut or left of BODY PART.

- **Body part = the operation's `section`.** The factory's PLM sheets head their operations with
  SLEEVE, NECK, BODY, OUTER HOOD…, and the PLM import has stored that since CR-GOTC-02 R3. So
  there is no new field, only new ways to fill it: `PATCH /operations/:id { section }` (trimmed,
  UPPERCASE, up to 60, `''` clears) and an optional **Body part** column in the GOTC template (B,
  which moves the later columns one along; the import reads headers by text, so a template saved
  before this still imports). `bodyPartOf` reads "Sleeve" and " SLEEVE " as one part.
- **Metres are split by body part; cones are not.** `rollUpByThread` splits each (thread, colour)
  by body part in order of first use, and `CalculationThread.bodyParts` carries it. One cone sews
  every body part that uses its thread, so cones per body part would add up to more than there is
  to buy. The cone count is printed once per thread and colour, and the CONES column still adds up
  to the order. No total moved: 293 and 1,439,048 m on STY-4471, pinned in the domain tests.
- **Orders freeze the split** (`lines[].bodyParts`), like everything else on them. An order made
  before this has none and prints "—" on one row per thread: which body parts it was for was never
  recorded, and it is not rebuilt from today's operations. No migration. *(The "—" is superseded by
  CR-GOTC-07 R2: the names, and only the names, are now filled from the breakdown.)*
- **`GET /thread-summary`** lists styles (searched and paged as the garment library is) with every
  thread variation. It and `GET /garments` now cost a page through one function,
  `calculateGarments` (production line, per thread), so the library, the garment screen and the
  summary cannot disagree. Threads on an operation with no seam length are listed at 0 m: the point
  is to see every thread. The three counts of what is missing travel with each style.
- **`GET /garments/:id/thread-summary/export`** writes the sheet: a heading block, the format's
  header row, one row per body part and thread with nothing merged (so it sorts and filters), SUM
  totals, and notes for the cones rule and anything missing. It is generated on request; nothing is
  stored.
- **Thread names are brand first everywhere** through `threadName` — thread cells, labels, Tex
  "used on", refusals, the template's Threads sheet, the PLM export. `findThread` still accepts the
  old "90 Astra · …" label, so sheets already saved import unchanged. The printed thread cells of
  existing orders keep the old order of words: they are frozen text.
- Stock search matches the name as shown ("Astra 90").

Not built, and worth asking about:

- Searching the summary by thread ("which styles use Astra 90?") — likely the next question when a
  thread changes. The search is by style, garment or buyer.
- The thread library's search still matches brand or composition, not "Astra 90".
- One Excel file for several styles, or a printed sheet of the summary. The request was style-wise
  Excel.
- A fixed body part list. The field suggests, but takes any word, because the PLM's own headings
  vary ("SLEEVE DART -SHORT SLEEVE").

## CR-GOTC-07

From the factory, 30 Dec 2026 (WhatsApp, with pictures of the thread summary and of a purchase
summary whose BODY PART column was all "—"):

1. *"arrange body part order according to the operation breakdown."*
2. *"purchase summary filled data from operation breakdown. one line filled with comma. Example -
   sleeve,body..etc like that."*

- **R1 — the breakdown decides the order.** `bodyPartOrder` lists a style's body parts as its
  operations first reach them, and `ThreadSummaryItem.bodyPartOrder` carries it. The summary and its
  Excel sheet now list every SLEEVE thread, then every NECK thread, instead of thread by thread. A
  part the breakdown returns to later keeps its first place. Operations with no body part come last
  wherever they sit. Within a body part the threads keep their order, most cones first.
- A thread's own `bodyParts` follow the same order, not the thread's order of first use, so an
  order made from now on freezes them that way.
- **R2 — one line per thread and colour** on the purchase summary, its body parts joined by commas,
  with the line's whole metres and cones. `OrderLineDTO.bodyPartNames` is what it prints.
- **A gap is filled from the breakdown as it stands now.** An order made before its style had body
  parts recorded none, or not all. For those lines the names come from the style's operations, matched
  by thread **and** colour. This relaxes "the paper never changes" for this one label: no metre, cone
  or row is touched, nothing is written back, and it applies at any status. A line that recorded all
  its body parts never changes, and a recorded name is never dropped.
- **No match, no guess.** If the style no longer uses that thread in that colour, the line stays "—".
- If a part is renamed on the style after an order recorded only some of its parts, that order's line
  shows both names.
- No migration, and no total moved.
