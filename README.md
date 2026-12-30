# gotc-server

The API for GOTC — Garment Operation & Thread Cone planning.

Node 20+ · Express 5 · TypeScript (strict) · Mongoose 8 · zod · JWT in an httpOnly cookie.

---

## Running it

```bash
npm install
cp .env.example .env        # then set JWT_SECRET and MONGODB_URI
npm run seed:reset          # builds the demonstration factory
npm run dev                 # http://localhost:4000/api
```

`GET /api/health` → `{ "ok": true, "db": "connected" }`.

Sign in with any seeded account; the password for all of them is `demo1234`:

| Email | Role |
|---|---|
| `r.fernando@factory.lk` | Admin |
| `s.jaya@factory.lk` | Fabric technician |
| `n.perera@factory.lk` | Garment technician |
| `k.aluthge@factory.lk` | Project manager |

### Scripts

| Script | What it does |
|---|---|
| `npm run dev` | `tsx watch src/index.ts` |
| `npm run build` / `npm start` | `tsc` to `dist/`, then run it |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | the calculation vectors **and** the API integration suite |
| `npm run seed` | seeds, refusing if the database already holds data |
| `npm run seed:reset` | drops the GOTC collections and rebuilds |

### About the database

`npm run seed:reset` empties **only the nine GOTC collections** (`users`,
`rolepermissions`, `threads`, `machinetypes`, `fabrics`, `garments`, `operations`,
`coneorders`, `counters`). It never drops a database. Even so, point `MONGODB_URI` at a
database of GOTC's own — those collection names are common enough to collide with another
project's.

Transactions need a replica set. Atlas is one; a plain local `mongod` is not, and the server
falls back to non-transactional multi-document writes with a warning (see `NOTES.md`). For
real atomicity locally, run a single-node replica set:

```bash
mongod --replSet rs0 --dbpath ./data
mongosh --eval 'rs.initiate()'
# MONGODB_URI=mongodb://127.0.0.1:27017/gotc?replicaSet=rs0
```

---

## Layout

```
src/
├── index.ts                    boot: connect, cache the role matrix, listen, shut down cleanly
├── app.ts                      the Express app (helmet, cors, cookies, routes, error handler)
├── config/                     env.ts (zod, fails fast) · db.ts (connect with retry)
├── constants/domain.ts         roles, permissions, positions, statuses, transitions
├── domain/
│   ├── threadCalculation.ts    ← every metre and every cone. Pure functions.
│   └── threadCalculation.test.ts
├── models/                     Mongoose schemas, indexes, invariant hooks
├── schemas/                    zod request schemas — the API contract
├── dto/api-types.ts            every response shape; the client mirrors this file
├── services/                   business rules and transactions
├── controllers/                zod parse → service → status + json
├── routes/                     paths and guards only
├── middleware/                 auth, permissions, rate limit, the error envelope
├── seed/                       seed-data.ts · seed-runner.ts · seed.ts (CLI)
├── test/                       supertest suite against an in-memory replica set
└── utils/                      HttpError, logger, transactions, async handler
```

---

## Responses

**Success** bodies are the payload, bare: `200` read/update, `201` create, `204` delete.

**Every list endpoint pages** and answers in the same envelope:

```json
{ "items": [ … ], "total": 132, "page": 1, "limit": 25 }
```

`?page=` (default 1), `?limit=` (default 25, max 200 — beyond it is a `422`) and `?q=`
searching server-side. `/garments` adds `operationTotal`; `/orders` adds `counts` and
`totals`.

**Every** failure — thrown, rejected, zod, Mongoose, duplicate key — leaves through one
middleware in one shape:

```json
{
  "error": {
    "code": "IN_USE",
    "message": "Single Jersey 30s is used on STY-4471, STY-4488. Remove it from those garments first.",
    "details": { "styleNumbers": ["STY-4471", "STY-4488"] }
  }
}
```

`details` is omitted when there is nothing to add. The client maps `message` straight into
its notice strips, so the copy is verbatim from the design spec.

| Code | Status | Raised when |
|---|---|---|
| `UNAUTHENTICATED` | 401 | no cookie, expired cookie, wrong credentials |
| `FORBIDDEN` | 403 | signed in, but the role lacks that write permission |
| `NOT_FOUND` | 404 | unknown id or unknown route |
| `VALIDATION_FAILED` | 422 | zod or Mongoose validation; `details.issues` lists the fields |
| `IN_USE` | 409 | deleting a fabric, thread, machine type or Tex count still referenced |
| `DUPLICATE` | 409 | style number, fabric name, email, machine code, thread identity, Tex size |
| `INVALID_TRANSITION` | 409 | an order status move that is not on the allowed path |
| `LAST_ADMIN` | 409 | removing or demoting the last active admin |
| `ADMIN_PERMISSIONS_FIXED` | 409 | any write to the ADMIN permission row |
| `NOTHING_TO_ORDER` | 409 | creating a cone order when no operation carries a thread with a seam length yet (CR-GOTC-03 — replaces `INCOMPLETE_OPERATIONS`) |
| `INTERNAL` | 500 | anything unhandled |

---

## Endpoints

Base path `/api`. Everything except `/api/health` and `/api/auth/*` needs the session cookie.
**Permissions gate writes only** — any authenticated user may read any endpoint.

| Method | Path | Permission |
|---|---|---|
| `GET` | `/health` | — |
| `POST` | `/auth/login` · `/auth/logout` | — (login is rate-limited, 10 / 15 min / IP) |
| `GET` | `/auth/me` | signed in |
| `GET` | `/users` · `/role-permissions` | signed in |
| `POST`/`PATCH`/`DELETE` | `/users`, `/users/:id`, `/role-permissions/:role` | `users` |
| `GET` | `/threads?garmentId=` | signed in |
| `POST` | `/threads` | `master` **or** `operations` (inline creation) |
| `PATCH` | `/threads/:id` | `master` |
| `GET` | `/tex-counts?q=&page=&limit=` | signed in |
| `POST`/`PATCH` | `/tex-counts`, `/tex-counts/:id` | `master` |
| `GET` | `/machine-types` | signed in |
| `POST`/`PATCH` | `/machine-types…`, `/machine-types/:id/positions/:positionId` | `master` |
| `GET` | `/fabrics` | signed in |
| `POST`/`PATCH` | `/fabrics…` | `fabrics` |
| `GET` | `/garments` · `/garments/next-style-number` · `/garments/:id` | signed in |
| `POST`/`PATCH` | `/garments…`, `/garments/:id/duplicate` | `info` |
| `PATCH` | `/garments/:id/fabrics` — the style's whole fabric list (CR-GOTC-04) | `fabrics` |
| `DELETE` | `/garments/:id` · `/orders/:id` · `/threads/:id` · `/machine-types/:id` · `/fabrics/:id` · `/tex-counts/:id` | **Admin role only** (CR-GOTC-02) |
| `GET` | `/garments/:id/calculation?quantity=&wastagePercent=&roundingMode=&setupMode=` | signed in |
| `GET` | `/garments/:id/operations` | signed in |
| `POST` | `/garments/:id/operations` | `operations` |
| `GET` | `/garments/:id/operations/template` | signed in |
| `POST` | `/garments/:id/operations/import` | `operations` |
| `POST` | `/garments/:id/operations/import-plm` | `operations` |
| `GET` | `/garments/:id/operations/plm-export` | signed in |
| `PATCH` | `/garments/:id/operations/order` | `operations` |
| `PATCH`/`DELETE` | `/operations/:id`, `/operations/:id/threads` | `operations` |
| `GET` | `/orders?status=&q=&page=&limit=` · `/orders/:id` | signed in |
| `POST` | `/orders`, `/orders/:id/submit` | `orders` |
| `POST` | `/orders/:id/approve` · `/reject` · `/place` | `approve` |
| `POST` | `/orders/:id/complete` | `orders` |
| `PATCH` | `/orders/:id/remaining` | `orders` |
| `PATCH` | `/orders/:id/line-count` | `orders` |
| `GET` | `/thread-stock?q=&page=&limit=` | signed in |
| `GET` | `/thread-stock/groups?by=colour\|style\|order&q=&page=&limit=` (CR-GOTC-05) | signed in |
| `GET` | `/thread-summary?q=&page=&limit=` · `/garments/:id/thread-summary/export` (CR-GOTC-06) | signed in |

**Deletes are Admin only (CR-GOTC-02 R1).** Not a permission key: `requireAdmin` checks the role,
so no cell on the Roles screen can grant it. A non-admin gets `403 FORBIDDEN`, "Only an admin can
delete this." The `IN_USE` refusals still apply to an admin — a thread, machine type or fabric in
use stays. A cone order can be deleted at any status, and deleting a garment takes its operations
and **every** one of its orders with it.

`POST /orders/:id/complete` moves an `Ordered` order to `Completed` and records the cones left
when production closed: `{ lines: [{ threadId, colour, cones }], note? }`, one entry per order
line, `0 ≤ cones ≤` that line's cones (fractions allowed — a part-used cone). `PATCH
/orders/:id/remaining` takes the same body to correct the count on a `Completed` order.
`PATCH /orders/:id/line-count` counts **one** line from the thread stock screen:
`{ threadId, colour, usedCones }` or `{ threadId, colour, remainingCones }` — exactly one; the
other follows from the line's cones (`splitLineCount`, domain module). It works on an `Ordered`
or `Completed` order, and when the last uncounted line of an `Ordered` order is counted the
order moves to `Completed` with the same completion record.
`GET /thread-stock` derives the stock register from every `Ordered` and `Completed` order, per
(thread, colour): cones ordered, in production, used, available at the end, and the orders
behind each line. See `NOTES.md` §CR-GOTC-02.

`PATCH /operations/:id` also takes `colourCode?: string` (`''` clears it) and `machines?: number`
(integer 1–50, for PRODUCTION_LINE machine setup), and `section?: string` — the body part, stored
UPPERCASE, up to 60 characters, `''` clears it (CR-GOTC-06). Changing `machineTypeId` clears `threads`,
`colourOverrides` and `threadsPerPosition` — `colourCode` and `machines` are the operation's
own and survive. `PATCH /operations/:id/threads` takes
`{ positionId, threadId?: string | null, threadsPerPosition?: 1 | 2, colour?: string | null }`;
at least one of the three must be present. `threadsPerPosition: 2` on a BOBBIN is refused
(422, "A bobbin always carries one thread."). See CR-GOTC-01 below.

Printing has no endpoints: both sheets render in the browser from `GET /garments/:id` +
`/operations`, or from the order snapshot.

---

## The calculation

`GET /garments/:id/calculation` is the only source of numbers for the garment screen, the
thread-requirement table and both printed documents.

```
positionMetres    = (seamLengthCm / 100) × consumptionRatio × count × threadsPerPosition
operationMetres   = Σ positionMetres over the machine type's positions
threadMetres      = Σ positionMetres grouped by (thread, colour) at each position
metresOrder       = threadMetres × quantity
metresWithWastage = metresOrder × (1 + wastagePercent / 100)
rawCones          = metresWithWastage / coneYieldM
cones             = per the order's rounding mode
```

Nothing is rounded between those steps. Metres are rounded to 2 dp for transport and the
cone ceiling carries a 1e-9 float guard; everything else is display formatting in the client.

Rounding modes: `PER_THREAD` (default, `ceil` per thread, sum) · `PER_THREAD_PLUS_SAFETY`
(`+1` per thread) · `ORDER_TOTAL` (sum the raw counts, `ceil` once). The mode is chosen at
order creation, stored on the order and printed on the sheet.

**Cone orders are snapshots.** `POST /orders` freezes identity, quantity, wastage, rounding
mode, `rows`, `lines`, totals, `incompleteOperations` (CR-GOTC-03) and — since CR-GOTC-04 —
`setupMode`, each row's `machines` and the style's `threadMatchingRequirements`. Editing the
garment afterwards never changes an order that already exists.

### CR-GOTC-01 — colour, two threads per position, machine setup

- **Colour groups everything.** A thread library entry no longer carries a colour; an
  operation carries one `colourCode`, and any position may override it. The effective
  colour at a position is the override if set, else the operation's `colourCode` (both
  trimmed and UPPERCASE; `''` means not entered). Every grouping operation — the roll-up
  above, purchase cones, threading cones, cone order lines, breakdown cells — groups by
  `(threadId, colour)`, not by thread alone. `CalculationThread.key` is
  `` `${threadId}|${colour}` ``. An operation is complete only when it has a machine type and
  every position has both a thread and a non-empty colour; `GET .../operations` reports this
  as `completeness: { noMachineType, positionsWithoutThread, positionsWithoutColour }`
  alongside the existing `isComplete`.
- **Two threads per position.** `threadsPerPosition` is 1 (default) or 2 on NEEDLE,
  UPPER_LOOPER, LOWER_LOOPER and SPREADER; BOBBIN is always 1. Threading cones for a slot are
  `count × threadsPerPosition`, and when the same position carries the same (thread, colour)
  at 1 thread in one operation and 2 in another, the threading floor keeps the **maximum**,
  not the sum — one machine, re-used.
- **Machine setup** (`calculation.machineSetup.{sampleRoom,productionLine}`) is cones to
  mount, with no metres involved: `SAMPLE_ROOM` assumes one machine per machine type, where a
  changed layout on a repeated machine type is a re-thread that adds only the cones the
  changed positions need, and its totals equal the threading floor above; `PRODUCTION_LINE`
  gives every qualifying operation its own row — one row per operation, not per layout, so
  `machines` (default 1, integer 1–50) can be edited per operation — each needing a full set
  of `Σ count × threadsPerPosition` cones, `machines` times over.

See `NOTES.md` §CR-GOTC-01 for the full rationale, the pinned test vectors and the thread
migration this shipped with.

### CR-GOTC-02 — admin-only deletes, thread stock, PLM import and export

- **R1** — see the endpoint table: every delete on the five data tabs is Admin only.
- **R2** — an order gains a `Completed` status after `Ordered`. Completing it records the cones
  left per line (`remainingCones`), and `GET /thread-stock` sums the register:
  `conesAvailable = Σ remaining` over completed orders, `conesInProduction = Σ cones` over
  ordered ones, `conesUsed = Σ (cones − remaining)`. The sums are `rollUpThreadStock` in
  `domain/threadCalculation.ts`.
- **R3** — `POST /garments/:id/operations/import-plm` reads the factory's PLM
  operation-breakdown export (columns in `PLM_COLUMNS`, `constants/domain.ts`); `GET
  .../plm-export` writes the operations back in that layout. Operations gain `section` (the
  PLM's heading, "SLEEVE") and `plm` (its spec text, null for non-PLM operations).

### CR-GOTC-03 — Tex counts, and cone orders from the data entered so far

- **R1** — a Tex counts tab: `/tex-counts` is master data (`{ tex, description }`, `tex` a
  whole number 1–1000, unique). A thread points at one through `texCountId` (null = not set);
  `ThreadDTO` carries `texCountId` and `tex`. Tex flows, untouched by any arithmetic, onto
  `CalculationThread.tex` and is frozen on each order line (`OrderLineDTO.tex`). A Tex count
  in use cannot be deleted (`IN_USE`). The PLM importer uses a cell's "TEX 27" to choose
  between several threads of one brand.
- **R2** — `POST /orders` no longer waits for every operation to be complete. It orders what
  is assigned, and freezes the operations that were not complete as
  `OrderDTO.incompleteOperations: [{ sequence, name, completeness }]`
  (`OrderListItem.incompleteOperationCount` on the register). `calculation.canCreateOrder` now
  means "there is at least one cone to buy"; `calculation.incompleteOperations[]` gains
  `completeness`. The only refusal left is `409 NOTHING_TO_ORDER`. An order line's `colour`
  may be `''` — a thread whose positions have no colour yet.

See `NOTES.md` §CR-GOTC-03.

### CR-GOTC-04 — sample room or production line, thread matching, fabrics after creation

- **R1/R2** — the operation breakdown and the cone order are each made for the sample room or
  the production line (`MACHINE_SETUP_MODES`). `buildCalculation` takes `setupMode`, which
  decides only the threading floor: `SAMPLE_ROOM` (the default, and the floor every order was
  built on before) counts one machine of each type once; `PRODUCTION_LINE` takes
  `machineSetup.productionLine` per `(thread, colour)` — every operation's `machines` threaded
  at once. Metres never move. `GET .../calculation?setupMode=` previews either;
  `POST /orders { setupMode?, quantity? }` stores it as `OrderDTO.setupMode` (null on older
  orders) and each row's `machines`. Each `MachineSetup` also carries `allocation` (machines
  per machine type: 1 in the sample room, `Σ machines` on the line) and `totalMachines`.
  Since 21 Dec the garment screen's figures are the **production thread requirement** (it asks
  for `PRODUCTION_LINE`), and `GET /garments` costs `totalCones` the same way; the API defaults
  stay `SAMPLE_ROOM`.
- **R3** — `GarmentDTO.threadMatchingRequirements`: free text up to 2,000 characters, on
  `POST`/`PATCH /garments` (`info`); `''` deletes it. Duplicated with the style; frozen on
  every cone order made after it is entered.
- **R4** — `PATCH /garments/:id/fabrics { fabrics: [{ fabricId, parts }] }` replaces the
  style's fabric list after creation, under the `fabrics` permission ("library CRUD and part
  assignment"), with the creation rules: at least one, each once, each with a part.

See `NOTES.md` §CR-GOTC-04.

### CR-GOTC-05 — thread stock tabs

`GET /thread-stock/groups?by=colour|style|order` groups the register's order lines (every line
of every Ordered or Completed order) by colour, by style (garment) or by order. Each group
carries `threadCount`, `orderCount`, the register's cone figures — `rollUpThreadStock` over its
own lines — and the lines themselves, each with its thread and its order, so any line can be
counted with `PATCH /orders/:id/line-count`. Every grouping's `totals` equal `GET /thread-stock`'s.
`GET /thread-stock` itself is unchanged. See `NOTES.md` §CR-GOTC-05.

### CR-GOTC-06 — garment thread summary, body parts, brand-first thread names

- **R1** — `GET /thread-summary` lists styles with every (thread, colour) they use, each with its
  metres split by body part (`bodyParts: [{ bodyPart, metresWithWastage }]`) and its cones, at the
  garment screen's own figures. The body part is the operation's `section`: the PLM's heading, the
  GOTC template's Body part column, or `PATCH /operations/:id { section }`.
- **R2** — threads are named brand first: `threadName` → "Astra 90". Sheets saved with the old
  "90 Astra · …" labels still import.
- **R3** — order lines freeze the same `bodyParts`. Empty on an order made before it. Cones are
  never split: they are bought per thread and colour.
- **R4** — `GET /garments/:id/thread-summary/export` returns `<STYLE>-thread-summary.xlsx`.

See `NOTES.md` §CR-GOTC-06.

### CR-GOTC-07 — body parts follow the operation breakdown

- **R1** — each style on `GET /thread-summary` carries `bodyPartOrder`: its body parts as the
  breakdown first reaches them, `''` (none entered) last. The Excel export lists its rows in it.
- **R2** — order lines carry `bodyPartNames`, for the purchase summary's one line per thread
  ("SLEEVE, NECK, BODY"). What the order did not record is filled from the style's breakdown, by
  thread and colour. `bodyParts` stays exactly what was frozen.

See `NOTES.md` §CR-GOTC-07.

---

## Tests

```bash
npm test
```

- `src/domain/threadCalculation.test.ts` — all twelve vectors from `CALCULATIONS.md`, the
  string formatter's cases, and the seeded `STY-4471` figures pinned.
- `src/test/api.test.ts` — boots the app against an in-memory single-node replica set, seeds
  it, and walks the acceptance criteria of every phase in `BUILD_ORDER.md`: the error
  envelope, the seven booleans per role, a runtime permission grant taking effect without a
  restart, the `IN_USE` refusals, the twelve-operation reorder, the independent operation
  copy, the nothing-to-order refusal, and snapshot immutability.
- `src/test/cr03.test.ts` — CR-GOTC-03: the Tex counts tab and its guards, Tex on threads,
  calculations and order snapshots, Tex in PLM thread matching, and an order built from an
  incomplete breakdown through to completion.
- `src/test/cr04.test.ts` — CR-GOTC-04: sample room and production line orders and previews
  (291 and 293 cones on the seed), an operation's machines reaching the production line floor,
  thread matching requirements entered, deleted, frozen and duplicated, and fabrics added to
  an existing style under the `fabrics` permission.
- `src/test/cr05.test.ts` — CR-GOTC-05: the thread stock by colour, style and order adding up to
  the same cones as by thread, the shape and order of each grouping, search choosing whole
  groups, and a line counted from a grouped tab.
- `src/test/cr06.test.ts` — CR-GOTC-06: the body part of an operation, the thread summary agreeing
  with the garment screen and the library, its Excel sheet, the split frozen on an order, older
  orders without it, brand-first names, and importing old and new template labels.
- `src/test/cr07.test.ts` — CR-GOTC-07: body parts in the breakdown's order on the summary and its
  Excel sheet, following a reorder; and the purchase summary's names filled from the breakdown
  without changing a figure, a recorded name or the stored order.

See `NOTES.md` for decisions taken, gaps in the specification, and what was deliberately
left out of phase 1.
