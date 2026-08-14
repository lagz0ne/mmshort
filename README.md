# mmshort

A diagram shortlink service, in the shape of [diashort](https://diashort.tini.works/): POST Mermaid
or D2 source, get back a short code and a URL you can re-fetch. Re-POST the same code to version an
evolving diagram. Expired versions are swept by a cron job.

Mermaid rendering is done by [merman](https://github.com/Latias94/merman) through `@mermanjs/node`.
D2 rendering uses the official `@terrastruct/d2` WebAssembly package. **No headless browser, no
DOM, no Puppeteer.**

Built on [`@pumped-fn/pumped`](https://www.npmjs.com/package/@pumped-fn/pumped), everything from
npm, typechecked with TypeScript 7, every untrusted value validated by zod.

See [The Pumped-fn pattern in mmshort](docs/pumped-fn-pattern.md) for the graph rules, ownership
model, test seam, edge layout, and a checklist for adding work safely.

## Run it

```bash
pnpm install
pnpm dev                      # vite dev server with HMR on http://localhost:5173
```

```bash
curl -X POST http://localhost:5173/render \
  -H 'Content-Type: application/json' \
  -d '{"source":"flowchart LR\n  A --> B","format":"mermaid"}'
# {"shortlink":"2504e2","version":1,"url":"http://localhost:5173/d?s=2504e2&v=1","expiresAt":"..."}

curl -X POST http://localhost:5173/render \
  -H 'Content-Type: application/json' \
  -d '{"source":"server -> db: query","format":"d2"}'

curl "http://localhost:5173/d?s=2504e2&v=1"    # { ..., "svg": "<svg id=\"merman\" ...>" }
curl "http://localhost:5173/list"              # newest version of every shortlink
```

Production build and CLI:

```bash
pnpm build                                     # dist/server.mjs + dist/cli.mjs
pnpm start                                     # run the built server
bun dist/cli.mjs render --json '{"source":"graph TD\n A --> B","format":"mermaid"}'
bun dist/cli.mjs render --json '{"source":"server -> db: query","format":"d2"}'
bun dist/cli.mjs list
bun dist/cli.mjs purge
pnpm graph                                     # print the static graph as JSON, runs no factory
pnpm lint                                      # check Pumped graph rules
pnpm test
pnpm typecheck
```

## Lint

Run the Pumped graph checks with:

```bash
pnpm lint
```

This runs `pumped-lite-lint` across the repo and treats every warning as a failure. Do not use
`pumped lint`: the `pumped` CLI has no lint command, and that unknown command can exit successfully
without scanning a file.

Graph code imports its atoms, flows, tags, and test scope tools from `@pumped-fn/lite`, so the
scanner can see every graph rule. Raw SQLite file access stays in `src/transport/database.ts`, and
each test creates and owns its own scope.

## Endpoints and commands

| Edge | Route / command | Flow |
| --- | --- | --- |
| `src/server/render.ts` | `POST /render` | `renderDiagram` |
| `src/server/diagram.ts` | `GET /d?s=<code>&v=<n>` | `readDiagram` |
| `src/server/list.ts` | `GET /list` | `listDiagrams` |
| `src/cli/render.ts` | `render --json '{...}'` | `renderDiagram` |
| `src/cli/list.ts` | `list` | `listDiagrams` |
| `src/cli/purge.ts` | `purge` | `purgeExpired` |
| `src/jobs/cleanup.ts` | cron `*/5 * * * *` | `purgeExpired` |

Every HTTP and CLI edge is a re-export plus a `meta` tag. No wrapper flows, so a preset aimed at
`renderDiagram` reaches the HTTP route and the CLI command alike. The job edge is different: it
exports a `schedule()` atom because cadence and tick execution are behavior, not metadata.

## The graph

```text
default tags: clock, baseUrl, ttlMinutes, dataFile              (src/domain/contracts.ts)
app overrides: env values, scheduler.backend                    (src/app.ts)
        |
atom: database      -- Bun SQLite transport, reads dataFile
        |
atom: diagramDatabase -- initializes the diagram schema
        |
flows: appendDiagram / findDiagram / listStoredDiagrams / deleteExpiredDiagrams

atom: mermaid       -- Mermaid transport, owns native engine cleanup
        |
flow: renderMermaid -- traced Mermaid render action

atom: d2Worker      -- D2 transport, owns WebAssembly worker cleanup
        |
flow: renderD2      -- traced D2 render action
        |
flow: renderSvg     -- format action, maps renderer errors

atom: ids           -- random byte transport
        |
flow: mintShortlink -- traced shortlink action
        |
flows: renderDiagram / readDiagram / listDiagrams / purgeExpired
        |
edges: src/server/*  src/cli/*  src/jobs/*
```

This is the conceptual union of the server, CLI, and runtime job paths. `pnpm graph` inspects the
server target without executing a factory; `pnpm exec pumped graph --target cli` inspects the CLI
target. Static analysis reports declared deps, tags, and edge metadata. It also reports factory
bodies as honest `unknowns` instead of guessing what they do.

The cleanup schedule closes over `purgeExpired`, so the server graph shows
`root:jobs:cleanup -> atom:cleanup -> tag:scheduler.backend`. The CLI graph shows the complete
`purgeExpired -> deleteExpiredDiagrams -> diagramDatabase` path because `purgeExpired` is a direct
CLI entry there.

## Why the seams are where they are

`database` is the raw storage transport atom. It reads the defaulted `dataFile` tag, opens
`bun:sqlite`, enables WAL mode, and closes its connection through `ctx.cleanup`. There is no opener
function with runtime switches and no SQLite package to install.

`diagramDatabase` is the schema atom above the raw connection. It creates the table and index once.
The four reusable store actions are flows: `appendDiagram`, `findDiagram`, `listStoredDiagrams`, and
`deleteExpiredDiagrams`. Each flow depends directly on `diagramDatabase`, runs one incremental SQL
operation, and parses returned rows with zod. Version numbers are allocated inside the insert
statement, so separate processes cannot overwrite each other's view of history.

Tests do not replace the store. Each scope gets a temporary SQLite path through the `dataFile` tag,
so tests run the exact SQL used by the server and CLI. Two concurrency tests open the same database
from separate scopes before writing. This proves the old lost-write case with the shipping code.

`mermaid` and `d2Worker` are transport atoms. They own their engine cleanup. `d2Worker` also serializes
access to its worker. `renderMermaid` and `renderD2` are the visible render actions. `renderSvg` sits
above both format flows. It selects the format and converts invalid source into
`{ ok: false, message }`. Tests preset `mermaid` and `d2Worker`, so the shipping `renderD2` and
`renderSvg` flows still run; live build checks exercise both real transports.

`ids` is the random-byte transport atom. `mintShortlink` is the visible action above it. A runtime
extension sees the flow execution tree. For a render that mints a Mermaid link, that tree is
`renderDiagram` → `renderSvg` → `renderMermaid`, followed by `mintShortlink` → `appendDiagram`.
Read, list, and purge similarly call `findDiagram`, `listStoredDiagrams`, and
`deleteExpiredDiagrams` as child flows. Calls inside an atom value, such as `ids.next()` or a SQL
statement, stay inside that transport or capability boundary and are not separate execution nodes.

`clock` is a tag, not an atom, because expiry tests need to move time without touching the graph.

The result: `tests/diagrams.test.ts` uses only `createScope({ presets, tags, extensions })`. No
`vi.mock`, no module interception, no test-only entry point. Tests that check validation use
`rawInput`, which accepts unknown values; tests that check behaviour use the typed `input` shape.
The flow's real Zod parser runs before dependencies for both call shapes.

## Validation: schemas, not casts

There are no type casts anywhere in `src/`. Every value that crosses a boundary is parsed by a zod schema
in `src/domain/contracts.ts`, and the TypeScript types are inferred *from* those schemas:

```ts
export type Diagram = z.infer<typeof diagramSchema>
export type Fault = z.infer<typeof faultSchema>
```

Four boundaries, four schemas:

| Boundary | Schema | What it stops |
| --- | --- | --- |
| HTTP body / CLI `--json` | `renderInputSchema` | bad `source`, `format`, or `shortlink` |
| Query string | `readInputSchema` | `?v=abc`; coerces `?v=1` to a real number |
| Rows read from SQLite | `diagramSchema`, `diagramsSchema`, `diagramIdentitiesSchema` | bad column values; revives `Date`s |
| `process.env` | inline in `src/app.ts` | a non-numeric `MMSHORT_TTL_MINUTES` at boot |

Because `parse` runs before dependency resolution, a malformed request never reaches the store or
the renderer. Lite wraps the thrown `ZodError` in a `ParseError`, which `src/app.ts` turns into a
400 carrying the issue tree:

```json
{"kind":"invalid-input","issues":{"errors":[],"properties":{"source":{"errors":["Invalid input: expected string, received undefined"]}}}}
```

Faults are for failures that only the domain can decide. They are raised with `ctx.fail`, and
`mapError` validates them on the way out rather than casting:

```ts
const faultStatus = { "invalid-source": 400, "not-found": 404 } satisfies Record<Fault["kind"], number>

const fault = faultSchema.safeParse(error.fault)
if (!fault.success) return undefined
return { status: faultStatus[fault.data.kind], body: fault.data }
```

The `satisfies` makes a new fault kind a compile error until it gets a status. The same mapper
drives the CLI's exit code.

## Imports

`~/` points at `src/`, so nothing walks back up the tree:

```ts
import { purgeExpired } from "~/domain/flows"
```

The alias is defined once in `alias.ts` and consumed by `vite.config.ts` and `tsconfig.json`. Bun's
test runner reads the TypeScript path mapping too.

## Config

Defaults live on the tags and infer their types. The environment schema reads each tag's
`defaultValue`, so defaults have one source. Environment overrides are parsed once at boot, and a
bad value fails immediately instead of at first use. The app passes the environment tags as one
nested tag array and the scheduler backend as one tag; Lite accepts both forms in the same input.

| Env var | Default |
| --- | --- |
| `MMSHORT_BASE_URL` | `http://localhost:5173` |
| `MMSHORT_TTL_MINUTES` | `60` |
| `MMSHORT_DATA_FILE` | `.data/diagrams.sqlite` |

## Running on Bun

The built server and CLI run on Bun as-is, native rendering included:

```bash
pnpm build
pnpm start                                       # bun dist/server.mjs
bun dist/cli.mjs render --json '{"source":"graph TD\n A --> B"}'
bun dist/cli.mjs render --json '{"source":"server -> db: query","format":"d2"}'
pnpm compile                                     # dist/mmshort-server
PORT=3000 ./dist/mmshort-server
```

`pnpm compile` first builds the server, then produces one standalone Bun executable. It embeds the
Merman native addon and contract files plus D2's worker, WASM, and setup files. The compile plugin
makes those computed runtime dependencies visible to Bun. The executable needs no Bun install and
no `node_modules` directory at runtime. Its SQLite data file remains external and durable.

## Things worth knowing

**Vite 8 resolves `tsconfig` paths, but only when bundling.** `pumped build` finds `~/domain/flows`
with no `resolve.alias` at all — rolldown reads `tsconfig.json`. `pumped dev` uses the dev module
runner and fails with `ERR_MODULE_NOT_FOUND`. That is why `alias.ts` is still wired into
`vite.config.ts`: dropping it leaves the build green and dev broken. Bun tests read the path mapping
directly from `tsconfig.json`.

**Responses are always JSON.** A discovered server flow is returned through `context.json(...)`,
so this service hands back `{ svg: "<svg .../>" }` rather than serving `image/svg+xml` or an HTML
viewer page. That is why there is no `embed` URL here, unlike diashort.

**Path params do not reach flows.** `GET` input is built from the query string only, so routes read
`?s=<code>` instead of `/d/<code>`.
