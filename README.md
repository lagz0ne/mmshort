# mmshort

A diagram shortlink service, in the shape of [diashort](https://diashort.tini.works/): POST Mermaid
or D2 source, get back a short code and a URL you can re-fetch. Re-POST the same code to version an
evolving diagram. Expired versions are swept by a cron job.

Mermaid rendering is done by [merman](https://github.com/Latias94/merman) through `@mermanjs/node`.
D2 rendering uses the official `@terrastruct/d2` WebAssembly package. **No headless browser, no
DOM, no Puppeteer.**

Built on [`@pumped-fn/pumped@1.0.1`](https://www.npmjs.com/package/@pumped-fn/pumped) and
`@pumped-fn/lite@6.6.0`, everything from npm, typechecked with TypeScript 7, every untrusted value
validated by zod.

See [The Pumped-fn pattern in mmshort](docs/pumped-fn-pattern.md) for the graph rules, ownership
model, test seam, edge layout, and a checklist for adding work safely.

## Run it

Use Node `24.15.0` or newer on the Node 24 LTS line. `.node-version` pins local tools to the tested
`24.19.0` release. Package installs use pnpm `10.33.4`.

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
pnpm cli render --json '{"source":"graph TD\n A --> B","format":"mermaid"}'
pnpm cli render --json '{"source":"server -> db: query","format":"d2"}'
pnpm cli list
pnpm cli purge
pnpm check                                     # reject broken mounts or missing host tags
pnpm graph                                     # print the full static graph as JSON, runs no factory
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

Graph code imports its atoms, flows, tags, and test scope tools from `@pumped-fn/lite`. Entries,
host tags, app helpers, hosts, and analysis come from the single `@pumped-fn/pumped` entry point.
Raw SQLite file access stays in `src/transport/database.ts`, and each test creates and owns its own
scope.

The full gate is:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm check
pnpm graph
pnpm build
```

## Endpoints and commands

| Entry | Hosts | Flow |
| --- | --- | --- |
| `src/entries/render.ts` | `POST /render`; CLI `render` | `renderDiagram` |
| `src/entries/diagram.ts` | `GET /d?s=<code>&v=<n>` | `readDiagram` |
| `src/entries/list.ts` | `GET /list`; CLI `list` | `listDiagrams` |
| `src/entries/purge.ts` | CLI `purge`; cron `*/5 * * * *` as `cleanup` | `purgeExpired` |

Each file default-exports one `entry({ flow, tags })`. The tags choose its hosts. The render and
list flows therefore have one entry each, even though each runs on both HTTP and CLI. Presets still
reach the original flow because `entry()` keeps the flow by reference. Cleanup is the same
`purgeExpired` flow with a `schedule(...)` tag; it is no longer a scheduler atom.

## The graph

```text
default tags: clock, baseUrl, ttlMinutes, dataFile              (src/domain/contracts.ts)
app tags: parsed env values, HTTP error mapper                   (src/app.ts)
        |
atom: database      -- standard SQLite transport, reads dataFile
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
entries: render / diagram / list / purge                         (src/entries/*)
        |
host tags: route / command / schedule
```

`pnpm graph` inspects one full app manifest without executing a factory. It reports every entry,
host mount, declared dependency, tag, and honest `unknown` where static code cannot prove more. It
also includes `failures`, such as an entry with no host, a duplicate route or command, or a required
ambient tag that one of the entry's hosts cannot provide. `pnpm check` prints those failures and
exits 1; `pnpm build` refuses to emit a broken manifest.

Because `purgeExpired` is the purge entry's flow, the same graph shows the complete
`purgeExpired -> deleteExpiredDiagrams -> diagramDatabase` path for both its command and schedule
mounts. The cron host owns scheduler setup. No scheduler atom or backend tag is part of the app
graph.

## Why the seams are where they are

`database` is the raw storage transport atom. It reads the defaulted `dataFile` tag, opens
`node:sqlite`, enables WAL mode, and closes its connection through `ctx.cleanup`. There is no opener
function with runtime switches and no SQLite package to install. The Node engine floor is `24.15.0`,
where `node:sqlite` reached release-candidate status.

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

The result: `tests/diagrams.test.ts` uses the public `createScope`, `httpHost`, and `cronHost` seams.
There is no `vi.mock`, module interception, or test-only product entry point. Tests that check
validation use `rawInput`, which accepts unknown values; tests that check behaviour use the typed
`input` shape. The flow's real Zod parser runs before dependencies for both call shapes.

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
the renderer. Lite wraps the thrown `ZodError` in a `ParseError`. The `httpError` tag bound by
`src/app.ts` turns it into a 400 carrying the issue tree:

```json
{"kind":"invalid-input","issues":{"errors":[],"properties":{"source":{"errors":["Invalid input: expected string, received undefined"]}}}}
```

Faults are for failures that only the domain can decide. They are raised with `ctx.fail`, and
`mapHttpError` validates them at the HTTP boundary rather than casting:

```ts
const faultStatus = { "invalid-source": 400, "not-found": 404 } satisfies Record<Fault["kind"], number>

const fault = faultSchema.safeParse(error.fault)
if (!fault.success) return undefined
return { status: faultStatus[fault.data.kind], body: fault.data }
```

The `satisfies` makes a new fault kind a compile error until it gets an HTTP status. The CLI has a
fixed policy instead: invalid input exits 2, a declared flow fault exits 3, and an unexpected error
exits 1. The HTTP mapper cannot change those codes.

## Imports

`~/` points at `src/`, so nothing walks back up the tree:

```ts
import { purgeExpired } from "~/domain/flows"
```

The alias is defined once in `alias.ts` and consumed by `pumped.config.ts`, `vitest.config.ts`, and
`tsconfig.json`.

## Config

Defaults live on the tags and infer their types. The environment schema reads each tag's
`defaultValue`, so defaults have one source. Environment overrides are parsed once at boot, and a
bad value fails immediately instead of at first use. The app binds only those environment values
and `httpError(mapHttpError)`. The cron host supplies an in-process scheduler when it sees the
purge entry's `schedule` tag.

| Env var | Default |
| --- | --- |
| `MMSHORT_BASE_URL` | `http://localhost:5173` |
| `MMSHORT_TTL_MINUTES` | `60` |
| `MMSHORT_DATA_FILE` | `.data/diagrams.sqlite` |

## Running on Node

The built server and CLI run on Node, with both native renderers enabled:

```bash
pnpm build
pnpm start                                       # node dist/server.mjs
pnpm cli render --json '{"source":"graph TD\n A --> B"}'
pnpm cli render --json '{"source":"server -> db: query","format":"d2"}'
```

Pumped plans each artifact from the entry tags. This app's server includes the HTTP and cron hosts;
its CLI includes only the command host. The CLI bundle does not pull in Hono or the scheduler, and
neither production artifact imports Vite at runtime.

## Production container

The production image keeps Pumped's generated `dist/server.mjs` unchanged. It installs only
production packages, keeps the app code read-only, runs as the unprivileged `node` user, and stores
SQLite data under `/data`.

Merman currently provides a Linux x64 native package, so build this image for `linux/amd64`:

```bash
docker build --platform linux/amd64 -t mmshort:node .

docker run --rm --init --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
  -p 127.0.0.1:3000:3000 \
  -v mmshort-data:/data \
  -e MMSHORT_BASE_URL=http://localhost:3000 \
  mmshort:node
```

Set `MMSHORT_BASE_URL` to the real public URL when deployed. Keep the `/data` volume: it contains the
SQLite database. Docker checks the local server port without reading diagram data.

## Perry trial

[`@perryts/perry`](https://github.com/PerryTS/perry) is pinned and wired to the Pumped output. Perry
must consume `dist/server.mjs`; compiling a source edge directly would skip Pumped's discovery and
generated runtime setup.

Perry needs Clang and a C linker. Its `0.5.1220` Linux x64 npm binary also needs glibc `2.39`, so the
commands below do not start on this repo's Debian 12 host (glibc `2.36`). The compiler results below
were checked in a clean Debian Trixie container.

```bash
pnpm compile:check                              # lower modules without linking
pnpm compile                                    # try dist/mmshort-server
```

The trial uses Perry's strict checks and WebAssembly runtime. `package.json` lists every external
package in both Perry's compile list and its matching trust list.

Perry `0.5.1220` can lower the built server to 139 native modules with no JavaScript fallback. The
npm compiler package cannot finish the link because its Linux package omits Perry's HTTP extension
archive. The full Perry release bundle supplies that archive, but it does not solve the remaining
app limits: `@mermanjs/node` ships a Node native addon that Perry cannot load, and D2 still needs its
worker and embedded files. The Node build remains the working production path.

## Things worth knowing

**Pumped owns Vite 8.** `vite.config.ts` is ignored in Pumped 1.0. The shared `alias.ts` mapping and
the native-renderer SSR exclusions live under `vite` in `pumped.config.ts`. Vitest consumes the same
alias through `vitest.config.ts`.

**This service returns JSON by choice.** Pumped renders flow output as JSON by default, which gives
this service `{ svg: "<svg .../>" }` rather than an `image/svg+xml` or HTML viewer response. A flow
can opt into a raw body, headers, or another status through Pumped's ambient `httpResponse` tag.

**The read API keeps query parameters.** Pumped 1.0 can merge path parameters into raw input, but
mmshort's public shape remains `GET /d?s=<code>&v=<n>`.
