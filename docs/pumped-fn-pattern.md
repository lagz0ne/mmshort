# The Pumped-fn pattern in mmshort

This guide explains the pattern used by this repo. It describes the versions pinned in
[`package.json`](../package.json): `@pumped-fn/lite@6.3.0` and `@pumped-fn/pumped@0.3.2`.

The short rule is:

> Make every replaceable dependency and business action a visible graph edge. Keep raw side
> effects inside declared transport or root boundaries. Let the boundary that creates a scope or
> context own its cleanup.

## Lite and Pumped have different jobs

`@pumped-fn/lite` is the graph runtime. Domain code uses it to define atoms, flows, tags, presets,
and scopes.

`@pumped-fn/pumped` is the app compiler and runner. It finds HTTP, CLI, and job entry files, builds
the selected graph, and runs that graph in development or production.

```text
Pumped edge -> feature flow -> capability flow -> atom -> platform
```

Domain modules do not need the Pumped framework. They import graph primitives from
`@pumped-fn/lite`. The app config, compiler config, and discovered edges import Pumped helpers.

## Ownership model

A running server, CLI process, or test creates a scope. The scope owns atom values and their
cleanup. Each request, command, job tick, or test execution runs in an execution context.

```text
process/test -> scope -> atom lifetime
request/job  -> context -> flow and resource lifetime
```

In this app:

- Pumped's generated runtime creates and owns the shared process scope.
- HTTP requests, commands, and job ticks use separate execution contexts.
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
only storage layer that touches `node:fs` and `bun:sqlite`. Its atom:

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
Lower layers must not import feature or edge modules.

| Layer | Files | Responsibility |
| --- | --- | --- |
| App config seam | `src/app.ts` | Describe environment-backed tags, scheduler backend, and error mapping for Pumped's generated root |
| Edge discovery | `src/server/*`, `src/cli/*`, `src/jobs/*` | Attach HTTP/CLI metadata or schedule a flow |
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
reach a store flow, then `diagramDatabase`, then `database`. Purge follows that shape when executed
as a CLI command or job tick.

### Static graph and runtime trace are different

`pnpm graph` asks Pumped to inspect the server target without running a factory. It can report:

- discovered roots;
- atoms, flows, and tags reachable through declared dependencies;
- `depends-on`, `reads-tag`, `executes`, `resolves`, and metadata edges;
- honest `unknowns` for factory bodies and the app error mapper.

The package script selects the server target. Use this for the CLI target:

```bash
pnpm exec pumped graph --target cli
```

The two reports are not identical. The cleanup job exports a `schedule()` atom. That atom closes
over `purgeExpired`, so static analysis sees the cleanup root, schedule atom, and scheduler backend,
but it does not guess through the closure to the purge flow. The CLI report does show the purge flow
because it is a direct CLI entry.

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
Lite wraps them in `FlowFault`. The root `mapError` validates the fault and maps it to an HTTP
status or CLI failure. Parse failures arrive as `ParseError` and map to a 400 response.

Unexpected programming or infrastructure errors are not converted into fake domain results. They
continue through the normal error and extension path.

## Entry files preserve handle identity

HTTP and CLI entry files are thin. They re-export the real flow as the default export and put edge
metadata beside it:

```ts
import { route } from "@pumped-fn/pumped/meta"

export { renderDiagram as default } from "~/domain/flows"

export const meta = route({ method: "POST", path: "/render" })
```

Do not spread a flow handle to add route or command metadata. Spreading creates a different object,
so a preset aimed at the original flow may miss the edge. A plain re-export keeps one identity.

A wrapper flow is only useful when the edge truly adapts input or output. It should not exist only
to attach a route name.

Jobs are different because scheduling is behavior. [`src/jobs/cleanup.ts`](../src/jobs/cleanup.ts)
default-exports `scheduler.schedule(...)`, points it at `purgeExpired`, and lets the scheduler own
each tick context.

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

## Lint rules that protect the pattern

Run:

```bash
pnpm lint
```

The script scans the whole repo with `pumped-lite-lint --max-warnings 0`, so warnings fail too.
`pumped lint` is not a command and must not be used.

Graph primitives import directly from `@pumped-fn/lite` in this repo. The current standalone
scanner recognizes those imports. `src/app.ts` imports only the Pumped-specific `app()` helper from
`@pumped-fn/pumped/app`; edge files import metadata from `@pumped-fn/pumped/meta`.

| Bad shape | Why it is bad | Use instead |
| --- | --- | --- |
| Raw filesystem, network, time, random, or process access in a feature factory | The side effect is hidden | A transport atom, tag, resource, or composition root |
| Module-level client singleton | Tests cannot replace the edge per scope | Construct the client in an atom and preset that atom |
| Hidden tag lookup | The graph cannot show the dependency | `tags.required`, `tags.optional`, or `tags.all` in `deps` |
| Shared scope factory or product helper accepting a scope | Ownership becomes unclear | Create and dispose scopes at roots and test use sites |
| Module mocks or test-only product branches | Tests use another graph | Presets and tags at `createScope` |
| Hidden child-flow execution | The graph misses an action edge | Declare the child flow in `deps` and call its bound handle |
| Spread graph handles | Identity and presets can split | Re-export the same handle or use a real adapter flow |
| Mutable module state | State leaks across scopes | A scope-owned atom |
| Config captured in a handle factory closure | Roots cannot choose it cleanly | A typed tag declared in `deps` |

## Adding a feature

Use this order:

1. Define the input, output, row, and fault schemas in the contracts layer.
2. Put new platform IO in a transport atom. Register cleanup where the value is created.
3. Put reusable actions in flows. Declare every atom, child flow, resource, and tag in `deps`.
4. Put the use case in a feature flow. Parse untrusted input and use typed faults for expected
   domain outcomes.
5. Add a thin server or CLI re-export with sibling metadata, or a scheduler entry for a job.
6. In tests, create the scope at the use site. Preset the smallest useful edge and dispose the
   scope.
7. Run the full gate:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm graph
```

If the graph cannot show a dependency, a test cannot replace it cleanly, or the creator is not the
clear cleanup owner, the pattern is not finished yet.
