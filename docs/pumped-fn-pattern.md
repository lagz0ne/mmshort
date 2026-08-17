# The Pumped-fn pattern in mmshort

This guide explains the pattern used by this repo. It describes the versions pinned in
[`package.json`](../package.json): `@pumped-fn/lite@6.6.0` and `@pumped-fn/pumped@1.0.1`.

The short rule is:

> Make every replaceable dependency and business action a visible graph edge. Keep raw side
> effects inside declared transport or root boundaries. Let the boundary that creates a scope or
> context own its cleanup.

## Lite and Pumped have different jobs

`@pumped-fn/lite` is the graph runtime. Domain code uses it to define atoms, flows, tags, presets,
and scopes.

`@pumped-fn/pumped` is the app compiler and runner. It finds `src/entries/*.ts`, checks one app
manifest, and mounts each entry on the hosts selected by its tags.

```text
Pumped entry -> host tag -> feature flow -> capability flow -> atom -> platform
```

Domain modules do not need the Pumped framework. They import graph primitives from
`@pumped-fn/lite`. App config, compiler config, entries, host tags, hosts, and static analysis import
from the single `@pumped-fn/pumped` entry point.

## Ownership model

A running server, CLI process, or test creates a scope. The scope owns atom values and their
cleanup. Each request, command, job tick, or test execution runs in an execution context.

```text
process/test -> scope -> atom lifetime
request/job  -> context -> flow and resource lifetime
```

In this app:

- Pumped's generated runtime creates and owns one shared process scope.
- `httpHost`, `cliHost`, and `cronHost` give requests, commands, and ticks separate execution
  contexts.
- `scope.run({ flow, input })` creates and closes a temporary context for one call.
- A caller that creates a scope must call `scope.dispose()`.
- An atom that opens a client or worker registers cleanup with its factory context.
- A future per-request value, such as a transaction, belongs in `resource()`, not an atom.

Do not create scopes inside product helpers. Scope creation belongs to Pumped's generated roots and
to test use sites. This is why `testScopeOptions()` returns plain options while each test calls
`createScope(...)` itself.

## Pick the right primitive

| Primitive | Owns or represents | mmshort example |
| --- | --- | --- |
| `tag()` | Typed config or ambient data chosen by a root or context | `clock`, `baseUrl`, `ttlMinutes`, `dataFile` |
| `atom()` | A scope-owned transport, client, cache, capability, or state value | `database`, `mermaid`, `d2Worker`, `ids` |
| `flow()` | A named action with input, dependencies, output, and optional typed faults | `renderDiagram`, `renderSvg`, `appendDiagram` |
| `resource()` | A value owned by one execution context | Not needed by this app today |
| `preset()` | A replacement for one atom, flow, or resource in one scope | Test renderers and deterministic IDs |
| `extension` | A wrapper around graph resolution or execution | The test that records every executed flow name |

Pumped adds one app boundary: `entry({ flow, tags })`. An entry keeps a real flow by reference. Its
`route`, `command`, and `schedule` tags state which hosts mount it. They are Pumped-owned Lite tags
used as mount facts; domain code normally has no reason to depend on them.

### Tags are visible config edges

Defaults are declared once in [`src/domain/contracts.ts`](../src/domain/contracts.ts). Production
values are parsed from `process.env` at the app config seam in [`src/app.ts`](../src/app.ts). The
generated runtime binds that config to its scope.

A consumer declares the tag in `deps`:

```ts
deps: {
  clock: tags.required(clock),
  base: tags.required(baseUrl),
}
```

This is different from reading a global or looking up a tag through `ctx.data`. The dependency is
now part of the static graph, a missing required value fails during dependency resolution, and a
test can bind another value without changing product code.

Use a tag for a root-selected value. Use an atom when the value must be constructed, cached, or
cleaned up by the scope.

### Atoms own long-lived values

[`src/transport/database.ts`](../src/transport/database.ts) is the raw SQLite boundary. It is the
only storage layer that touches `node:fs` and `node:sqlite`. Its atom:

- reads `dataFile` through a declared tag dependency;
- opens the database once for the scope;
- registers `client.close()` with `ctx.cleanup`;
- returns a small database capability to the next graph layer.

The Mermaid engine, D2 worker, and random ID provider follow the same shape. External libraries and
platform APIs stay at transport atoms. Feature flows depend on those atoms or on capabilities built
above them; they do not import raw IO.

`diagramDatabase` is a capability atom above `database`. It initializes the schema and returns the
same database capability. Store flows then perform one named action each.

### Flows make actions observable

A flow owns one action. It receives request data through `ctx.input` and receives graph values
through the second factory argument.

Child flows are declared in `deps`. The dependency value is a context-bound handle, so the parent
calls `child.exec({ input })`. That keeps parsing, presets, extensions, tags, faults, and cleanup on
the normal execution path.

Use a direct flow dependency when no defaults are needed. Use `controller(childFlow, options)` only
when the parent must preconfigure a child execution name, tags, or key, or prepare that execution.
Do not hide a reusable child behind `ctx.exec({ flow: childFlow })` inside the factory.

### Inline `fn` is for a named one-off operation

Use `ctx.exec({ fn })` or `scope.run({ fn })` when an operation needs a runtime execution edge but
does not deserve a reusable flow handle. A foreign SDK call used once is the common case.

An inline function must have:

- `name`, which is the runtime operation name;
- `params`, containing every runtime value the callback reads;
- optional `deps`, containing graph definitions that Lite should resolve;
- `fn`, whose arguments are resolved deps first, then the params tuple.

The callback receives neither `ctx` nor `scope`. It must not close over request input, mutable state,
or a resolved dependency. Pass those values through `params` so tracing and policy code can see the
operation inputs. Keep graph definitions in `deps` when the inline call owns that dependency edge.

At a composition root, the shape is:

```ts
await scope.run({
  name: "mailer.send",
  deps: { mailer },
  params: [message],
  fn: ({ mailer }, value) => mailer.send(value),
})
```

Inside a flow that already declares and receives an adapter dependency, pass the resolved adapter
and call input through `params`:

```ts
return ctx.exec({
  name: "mermaid.render",
  params: [mermaid, ctx.input],
  fn: (target, source) => target.render(source),
})
```

This creates a runtime child operation that extensions can observe. It does not add a new static
node to `pumped graph`, because static analysis does not execute or guess through factory bodies.

Use a flow instead when the operation needs reuse, parsing, typed faults, presets, streaming, or a
handle in another unit's `deps`. This app uses flows such as `renderMermaid` for those reusable
actions; it does not currently need an inline `fn` operation.

## The mmshort graph

The dependency direction is top to bottom in this table. Higher layers may import lower layers.
Lower layers must not import feature or entry modules.

| Layer | Files | Responsibility |
| --- | --- | --- |
| Compiler config | `pumped.config.ts` | Give Pumped the shared alias and native-renderer SSR exclusions |
| App config seam | `src/app.ts` | Bind parsed environment tags and the HTTP-only error mapper |
| Entry discovery | `src/entries/*` | Pair one flow with its `route`, `command`, and/or `schedule` host tags |
| Feature flows | `src/domain/flows.ts` | Render, read, list, and purge use cases |
| Action flows | `src/domain/renderer.ts`, `src/domain/d2.ts`, `src/domain/mermaid.ts`, `src/domain/ids.ts`, `src/domain/store.ts` | Named rendering, ID, and storage actions |
| Capability atoms | `src/domain/store.ts` | Initialize and expose the diagram database |
| Transport atoms | `src/transport/database.ts`, `src/domain/mermaid.ts`, `src/domain/d2.ts`, `src/domain/ids.ts` | Own SQLite, native engines, workers, random bytes, and cleanup |
| Contracts | `src/domain/contracts.ts` | Zod schemas, inferred data types, faults, and tags |

One Mermaid render follows these declared dependencies and flow actions:

```text
renderDiagram -> renderSvg -> renderMermaid
      |                         |
      +-> mintShortlink         +-> mermaid atom
      |
      +-> appendDiagram -> diagramDatabase -> database atom
```

The D2 path replaces `renderMermaid` with `renderD2` and the `d2Worker` atom. Read and list similarly
reach a store flow, then `diagramDatabase`, then `database`. The purge entry puts both `command` and
`schedule` tags on the same `purgeExpired` flow, so CLI and cron follow the same store path.

### Static graph and runtime trace are different

`pnpm graph` asks Pumped to inspect the full app manifest without running a factory. It can report:

- discovered entries and every host mount;
- atoms, flows, and tags reachable through declared dependencies;
- `depends-on`, `reads-tag`, `executes`, `annotates`, and host-provided tag edges;
- honest `unknowns` for factory bodies and the HTTP error mapper;
- `failures` for an unmounted entry, duplicate mounts, or a required ambient tag that one mounted
  host cannot provide.

There is no separate `--target server` or `--target cli` graph in Pumped 1.0. One entry can mount on
more than one host, so one report is the source of truth:

```bash
pnpm graph
pnpm check
```

`pumped check` prints the same failures and exits 1 when any exist. `pumped build` also refuses to
emit an invalid manifest. The graph now sees the purge flow directly through the purge entry. Cron
setup belongs to `cronHost`; the app has no scheduler atom or backend tag.

### Compiler settings belong to Pumped

Pumped 1.0 owns Vite and ignores `vite.config.ts`. This repo keeps its compiler overrides in
[`pumped.config.ts`](../pumped.config.ts):

```ts
import { defineConfig } from "@pumped-fn/pumped"
import { alias } from "./alias.ts"

export default defineConfig({
  vite: {
    resolve: { alias },
    ssr: { external: ["@mermanjs/node", "@terrastruct/d2"] },
  },
})
```

`vitest.config.ts` uses the same alias for tests. `tsconfig.json` supplies the matching `~/*` type
path.

### Host tags also plan bundles

The graph report is one full manifest, but production artifacts contain only the entries and hosts
they need. The render and list entries land in both artifacts because they each carry `route` and
`command`. The diagram entry is server-only. The purge entry lands in both because it carries
`command` and `schedule`.

For this app, `dist/server.mjs` includes HTTP and cron. `dist/cli.mjs` includes the CLI host but no
Hono or scheduler. Pumped's compiler owns Vite, so neither production artifact needs Vite at
runtime. This tag-based plan is the Pumped 1.0 bundling fix; source directory names no longer decide
which transport code ships.

Runtime extensions answer a different question. `wrapExec` observes flow executions such as
`renderDiagram`, `renderSvg`, and `renderMermaid`. A method call on an atom value, such as
`mermaid.render()`, `ids.next()`, or a SQL statement, is not a separate execution node. In this app,
those calls stay inside a named wrapper flow or a declared transport/capability boundary.

## Input and failure rules

There are two call shapes:

- `rawInput` accepts `unknown`, so HTTP, CLI, and other untrusted boundaries can pass data to a
  flow without a cast.
- `input` requires the flow's input type at compile time. Internal flows and focused behavior tests
  use it when TypeScript already knows the value's shape.

When a flow declares a real `parse` function, Lite runs it before dependency resolution for either
call shape. `typed<T>()` only supplies a TypeScript type; it is not runtime validation.

Boundary values are parsed with Zod. Types are inferred from the schemas instead of being asserted
with casts.

Expected domain failures are declared with `faults: typed<Fault>()` and raised with `ctx.fail(...)`.
Lite wraps them in `FlowFault`. `src/app.ts` binds `httpError(mapHttpError)`, which validates faults
and maps them to HTTP responses. Parse failures arrive as `ParseError` and map to HTTP 400.

The CLI host does not use `httpError`. Its policy is fixed: parse failures exit 2, declared flow
faults exit 3, and unexpected errors exit 1. This keeps CLI scripts stable when HTTP policy changes.

Unexpected programming or infrastructure errors are not converted into fake domain results. They
continue through the normal error and extension path.

## One entry can use several hosts

All four entry files live directly under `src/entries/`. Each default export is an entry. For
example, one render entry supplies both an HTTP route and a CLI command:

```ts
import { command, entry, route } from "@pumped-fn/pumped"
import { renderDiagram } from "~/domain/flows"

export default entry({
  flow: renderDiagram,
  tags: [
    route({ method: "POST", path: "/render" }),
    command({ name: "render", description: "Render diagram source and mint a shortlink" }),
  ],
})
```

`entry()` keeps the flow by reference, so a preset aimed at `renderDiagram` reaches both mounts. A
preset can also replace the entry bundle while its declared mount tags stay in place. Do not spread
a flow handle to add metadata; copying a handle forks its identity.

A wrapper flow is only useful when the edge truly adapts input or output. It should not exist only
to attach a route name.

The four entries are:

| File | Flow | Host tags |
| --- | --- | --- |
| `src/entries/render.ts` | `renderDiagram` | `POST /render`, command `render` |
| `src/entries/diagram.ts` | `readDiagram` | `GET /d` |
| `src/entries/list.ts` | `listDiagrams` | `GET /list`, command `list` |
| `src/entries/purge.ts` | `purgeExpired` | command `purge`, schedule `cleanup` every five minutes |

The last row is not a scheduler atom. `schedule({ name: "cleanup", cron: "*/5 * * * *" })` is a
host tag. `cronHost` reads it, opens a context for each tick, and owns its scheduler registration.

## Tests use the same graph seam

[`tests/diagrams.test.ts`](../tests/diagrams.test.ts) does not mock modules. Each use site creates a
scope with explicit tags, presets, and optional extensions.

The suite uses two test radii:

- Renderer and ID transport atoms are preset. Domain renderer and feature flows still run.
- SQLite is not preset. A temporary `dataFile` tag makes the real database transport safe for tests.

This proves both substitution and real storage behavior through the same public graph API. Tests
that need two application instances create two scopes that point at the same database file. Every
scope is disposed after use.

The execution-name test adds an extension instead of spying on modules. It proves that the reusable
flow-action tree is visible to `wrapExec` in the expected order. Calls on adapter values remain
inside those flow or transport boundaries unless code adds a named inline `fn` execution.

The cron test exercises the public host seam. It starts `cronHost` with the purge entry and a
test-owned scheduler backend, triggers the captured tick, and proves the real `purgeExpired` graph
removed the expired row. The backend tag exists only in that test scope; production app config has
no scheduler wiring.

The static-analysis test builds one manifest containing all four entries. It checks the complete
flow graph and asserts `report.failures` is empty. This is the same manifest rule enforced by
`pnpm check` before a build.

## Lint rules that protect the pattern

Run:

```bash
pnpm lint
```

The script scans the whole repo with `pumped-lite-lint --max-warnings 0`, so warnings fail too.
`pumped lint` is not a command and must not be used.

Graph primitives import directly from `@pumped-fn/lite` in this repo. The standalone scanner
recognizes those imports. Pumped concepts such as `app`, `entry`, `route`, `command`, `schedule`,
`httpError`, `cronHost`, `analyze`, and `defineConfig` all import from `@pumped-fn/pumped`; the old
`/app`, `/meta`, and `/runtime` subpaths are gone.

| Bad shape | Why it is bad | Use instead |
| --- | --- | --- |
| Raw filesystem, network, time, random, or process access in a feature factory | The side effect is hidden | A transport atom, tag, resource, or composition root |
| Module-level client singleton | Tests cannot replace the edge per scope | Construct the client in an atom and preset that atom |
| Hidden tag lookup | The graph cannot show the dependency | `tags.required`, `tags.optional`, or `tags.all` in `deps` |
| Shared scope factory or product helper accepting a scope | Ownership becomes unclear | Create and dispose scopes at roots and test use sites |
| Module mocks or test-only product branches | Tests use another graph | Presets and tags at `createScope` |
| Hidden child-flow execution | The graph misses an action edge | Declare the child flow in `deps` and call its bound handle |
| Spread graph handles | Identity and presets can split | Pass the original flow to `entry()` or use a real adapter flow |
| Mutable module state | State leaks across scopes | A scope-owned atom |
| Config captured in a handle factory closure | Roots cannot choose it cleanly | A typed tag declared in `deps` |

## Adding a feature

Use this order:

1. Define the input, output, row, and fault schemas in the contracts layer.
2. Put new platform IO in a transport atom. Register cleanup where the value is created.
3. Put reusable actions in flows. Declare every atom, child flow, resource, and tag in `deps`.
4. Put the use case in a feature flow. Parse untrusted input and use typed faults for expected
   domain outcomes.
5. Add one `src/entries/*.ts` file with `entry({ flow, tags })`. Put every needed host tag on it.
6. In tests, create the scope at the use site. Preset the smallest useful edge and dispose the
   scope.
7. Run the full gate:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm check
pnpm graph
pnpm build
```

If the graph cannot show a dependency, a test cannot replace it cleanly, or the creator is not the
clear cleanup owner, the pattern is not finished yet.
