import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MermanError } from "@mermanjs/node"
import { scheduler } from "@pumped-fn/lite-extension-scheduler"
import { FlowFault, ParseError, createScope, preset, type Lite } from "@pumped-fn/lite"
import { analyze } from "@pumped-fn/pumped"
import { afterEach, describe, expect, it } from "bun:test"
import appConfig from "~/app"
import { baseUrl, clock, dataFile, ttlMinutes } from "~/domain/contracts"
import { d2Worker, renderD2 } from "~/domain/d2"
import { listDiagrams, purgeExpired, readDiagram, renderDiagram } from "~/domain/flows"
import { ids, mintShortlink } from "~/domain/ids"
import { mermaid, renderMermaid } from "~/domain/mermaid"
import { renderSvg } from "~/domain/renderer"
import {
  appendDiagram,
  deleteExpiredDiagrams,
  diagramDatabase,
  findDiagram,
  listStoredDiagrams,
} from "~/domain/store"
import cleanup from "~/jobs/cleanup"

const START = new Date("2026-08-13T09:00:00.000Z")
const HOUR_LATER = new Date("2026-08-13T10:00:00.000Z")
const TWO_HOURS_LATER = new Date("2026-08-13T11:00:00.000Z")
const tempDirectories = new Set<string>()

function databasePath() {
  const directory = mkdtempSync(join(tmpdir(), "mmshort-"))
  tempDirectories.add(directory)
  return join(directory, "diagrams.sqlite")
}

function testScopeOptions(
  options: { now?: Date; path?: string; extensions?: Lite.Extension[] } = {}
): Lite.ScopeOptions {
  let issued = 0
  return {
    tags: [
      clock({ now: () => options.now ?? START }),
      baseUrl("https://mm.test"),
      ttlMinutes(60),
      dataFile(options.path ?? databasePath()),
      scheduler.backend(scheduler.inProcess()),
    ],
    extensions: options.extensions,
    presets: [
      preset(ids, { next: () => `id${++issued}` }),
      preset(mermaid, {
        render: (source) =>
          source.startsWith("nope")
            ? Promise.reject(new MermanError("No diagram type detected"))
            : Promise.resolve(`<svg data-source="${source}"/>`),
      }),
      preset(d2Worker, {
        render: (source) => Promise.resolve(`<svg data-source="${source}"/>`),
      }),
    ],
  }
}

afterEach(() => {
  for (const directory of tempDirectories) rmSync(directory, { recursive: true, force: true })
  tempDirectories.clear()
})

describe("mmshort", () => {
  it("mints a shortlink and links back to the read route", async () => {
    const scope = createScope(testScopeOptions())

    await expect(
      scope.run({ flow: renderDiagram, input: { source: "flowchart TD\n A --> B" } })
    ).resolves.toEqual({
      shortlink: "id1",
      version: 1,
      url: "https://mm.test/d?s=id1&v=1",
      expiresAt: HOUR_LATER,
    })

    await scope.dispose()
  })

  it("versions an existing shortlink instead of minting a new one", async () => {
    const scope = createScope(testScopeOptions())

    await scope.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B" } })
    const second = await scope.run({
      flow: renderDiagram,
      input: { source: "graph TD\n A --> C", shortlink: "id1" },
    })

    expect(second.version).toBe(2)
    await expect(scope.run({ flow: readDiagram, input: { s: "id1" } })).resolves.toMatchObject({
      version: 2,
      svg: '<svg data-source="graph TD\n A --> C"/>',
    })
    await expect(scope.run({ flow: readDiagram, input: { s: "id1", v: 1 } })).resolves.toMatchObject({
      version: 1,
    })

    await scope.dispose()
  })

  it("renders and stores D2 diagrams", async () => {
    const scope = createScope(testScopeOptions())

    const rendered = await scope.run({
      flow: renderDiagram,
      input: { source: "server -> db: query", format: "d2" },
    })

    await expect(scope.run({ flow: readDiagram, input: { s: rendered.shortlink } })).resolves.toMatchObject({
      format: "d2",
      source: "server -> db: query",
      svg: '<svg data-source="server -> db: query"/>',
    })

    await scope.dispose()
  })

  it("turns an unrenderable source into a typed fault", async () => {
    const scope = createScope(testScopeOptions())

    await expect(scope.run({ flow: renderDiagram, input: { source: "nope" } })).rejects.toMatchObject({
      name: "FlowFault",
      flow: "renderDiagram",
      fault: { kind: "invalid-source", message: "No diagram type detected" },
    })

    await scope.dispose()
  })

  it("traces every action as a flow execution", async () => {
    const names: (string | undefined)[] = []
    const scope = createScope(testScopeOptions({
      extensions: [
        {
          name: "capture-execution-names",
          wrapExec: async (next, _target, ctx) => {
            names.push(ctx.name)
            return next()
          },
        },
      ],
    }))

    await scope.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B" } })
    await scope.run({ flow: renderDiagram, input: { source: "a -> b", format: "d2" } })
    await scope.run({ flow: readDiagram, input: { s: "id1" } })
    await scope.run({ flow: listDiagrams })
    await scope.run({ flow: purgeExpired })

    expect(names).toEqual([
      "renderDiagram",
      "renderSvg",
      "renderMermaid",
      "mintShortlink",
      "appendDiagram",
      "renderDiagram",
      "renderSvg",
      "renderD2",
      "mintShortlink",
      "appendDiagram",
      "readDiagram",
      "findDiagram",
      "listDiagrams",
      "listStoredDiagrams",
      "purgeExpired",
      "deleteExpiredDiagrams",
    ])
    await scope.dispose()
  })

  it("rejects malformed input at the schema, before any dependency runs", async () => {
    const scope = createScope(testScopeOptions())

    await expect(scope.run({ flow: renderDiagram, rawInput: { source: "   " } })).rejects.toBeInstanceOf(ParseError)
    await expect(scope.run({ flow: renderDiagram, rawInput: { source: 42 } })).rejects.toBeInstanceOf(ParseError)
    await expect(scope.run({ flow: renderDiagram, rawInput: {} })).rejects.toBeInstanceOf(ParseError)
    await expect(
      scope.run({ flow: renderDiagram, rawInput: { source: "graph TD\n A-->B", shortlink: "NOT VALID" } })
    ).rejects.toBeInstanceOf(ParseError)
    await expect(
      scope.run({ flow: renderDiagram, rawInput: { source: "graph TD\n A-->B", format: "dot" } })
    ).rejects.toBeInstanceOf(ParseError)
    await expect(scope.run({ flow: readDiagram, rawInput: { s: "id1", v: "abc" } })).rejects.toBeInstanceOf(ParseError)

    await scope.dispose()
  })

  it("coerces query strings through the schema instead of casting them", async () => {
    const scope = createScope(testScopeOptions())

    await scope.run({ flow: renderDiagram, rawInput: { source: "graph TD\n A --> B" } })

    await expect(scope.run({ flow: readDiagram, rawInput: { s: "id1", v: "1" } })).resolves.toMatchObject({
      version: 1,
    })

    await scope.dispose()
  })

  it("maps a schema rejection to 400 with the zod issue tree", async () => {
    const scope = createScope(testScopeOptions())
    const error = await scope.run({ flow: renderDiagram, rawInput: {} }).catch((error: unknown) => error)

    expect(error).toBeInstanceOf(ParseError)
    const mapped = appConfig.mapError?.(error)
    expect(mapped?.status).toBe(400)
    expect(mapped?.body).toMatchObject({ kind: "invalid-input" })

    await scope.dispose()
  })

  it("faults on an unknown shortlink", async () => {
    const scope = createScope(testScopeOptions())

    await expect(scope.run({ flow: readDiagram, input: { s: "missing" } })).rejects.toMatchObject({
      name: "FlowFault",
      fault: { kind: "not-found", shortlink: "missing" },
    })

    await scope.dispose()
  })

  it("maps a fault to an HTTP status through the app error mapper", async () => {
    const scope = createScope(testScopeOptions())
    const error = await scope.run({ flow: readDiagram, input: { s: "missing" } }).catch((error: unknown) => error)

    expect(error).toBeInstanceOf(FlowFault)
    expect(appConfig.mapError?.(error)).toEqual({
      status: 404,
      body: { kind: "not-found", shortlink: "missing", version: undefined },
    })
    expect(appConfig.mapError?.(new Error("boom"))).toBeUndefined()

    await scope.dispose()
  })

  it("persists through SQLite so a fresh scope sees prior renders", async () => {
    const path = databasePath()

    const first = createScope(testScopeOptions({ path }))
    await first.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B" } })
    await first.dispose()

    const second = createScope(testScopeOptions({ path }))
    await expect(second.run({ flow: listDiagrams })).resolves.toEqual([
      { shortlink: "id1", version: 1, url: "https://mm.test/d?s=id1&v=1", expiresAt: HOUR_LATER },
    ])
    await second.dispose()
  })

  it("purges only what the clock says has expired", async () => {
    const path = databasePath()

    const seeded = createScope(testScopeOptions({ path }))
    await seeded.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B" } })
    await seeded.dispose()

    const later = createScope(testScopeOptions({ path, now: TWO_HOURS_LATER }))
    await later.run({ flow: renderDiagram, input: { source: "graph TD\n C --> D" } })

    await expect(later.run({ flow: purgeExpired })).resolves.toEqual({ dropped: ["id1/v1"] })
    await expect(later.run({ flow: listDiagrams })).resolves.toHaveLength(1)

    await later.dispose()
  })

  it("runs the same purge through the scheduled cleanup job", async () => {
    const path = databasePath()

    const seeded = createScope(testScopeOptions({ path }))
    await seeded.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B" } })
    await seeded.dispose()

    const later = createScope(testScopeOptions({ path, now: TWO_HOURS_LATER }))
    const registration = await later.resolve(cleanup)
    await registration.trigger()

    await expect(later.run({ flow: listDiagrams })).resolves.toEqual([])

    await later.dispose()
  })

  it("keeps writes from two scopes that opened the same store", async () => {
    const path = databasePath()
    const first = createScope(testScopeOptions({ path }))
    const second = createScope(testScopeOptions({ path }))

    await Promise.all([first.run({ flow: listDiagrams }), second.run({ flow: listDiagrams })])
    await Promise.all([
      first.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B", shortlink: "first" } }),
      second.run({ flow: renderDiagram, input: { source: "graph TD\n C --> D", shortlink: "second" } }),
    ])

    const observer = createScope(testScopeOptions({ path }))
    await expect(observer.run({ flow: listDiagrams })).resolves.toEqual([
      { shortlink: "first", version: 1, url: "https://mm.test/d?s=first&v=1", expiresAt: HOUR_LATER },
      { shortlink: "second", version: 1, url: "https://mm.test/d?s=second&v=1", expiresAt: HOUR_LATER },
    ])

    await Promise.all([first.dispose(), second.dispose(), observer.dispose()])
  })

  it("allocates distinct versions when two scopes write one shortlink", async () => {
    const path = databasePath()
    const first = createScope(testScopeOptions({ path }))
    const second = createScope(testScopeOptions({ path }))

    await Promise.all([first.run({ flow: listDiagrams }), second.run({ flow: listDiagrams })])
    const written = await Promise.all([
      first.run({ flow: renderDiagram, input: { source: "graph TD\n A --> B", shortlink: "shared" } }),
      second.run({ flow: renderDiagram, input: { source: "graph TD\n A --> C", shortlink: "shared" } }),
    ])

    expect(written.map((diagram) => diagram.version).sort()).toEqual([1, 2])
    const observer = createScope(testScopeOptions({ path }))
    const versions = await Promise.all([
      observer.run({ flow: readDiagram, input: { s: "shared", v: 1 } }),
      observer.run({ flow: readDiagram, input: { s: "shared", v: 2 } }),
    ])
    expect(versions.map((diagram) => diagram.source).sort()).toEqual([
      "graph TD\n A --> B",
      "graph TD\n A --> C",
    ])

    await Promise.all([first.dispose(), second.dispose(), observer.dispose()])
  })

  it("reports the declared server and CLI graphs without running a factory", () => {
    const serverReport = analyze({
      app: appConfig,
      entries: [
        { kind: "server", name: "render", file: "src/server/render.ts", flow: renderDiagram },
        { kind: "server", name: "diagram", file: "src/server/diagram.ts", flow: readDiagram },
        { kind: "server", name: "list", file: "src/server/list.ts", flow: listDiagrams },
        { kind: "jobs", name: "cleanup", file: "src/jobs/cleanup.ts", schedule: cleanup },
      ],
    })
    const cliReport = analyze({
      app: appConfig,
      entries: [
        { kind: "cli", name: "render", file: "src/cli/render.ts", flow: renderDiagram },
        { kind: "cli", name: "list", file: "src/cli/list.ts", flow: listDiagrams },
        { kind: "cli", name: "purge", file: "src/cli/purge.ts", flow: purgeExpired },
      ],
    })

    expect(serverReport.idOf(renderDiagram)).toBe("flow:render-diagram")
    expect(serverReport.idOf(renderSvg)).toBe("flow:render-svg")
    expect(serverReport.idOf(renderD2)).toBe("flow:render-d2")
    expect(serverReport.idOf(renderMermaid)).toBe("flow:render-mermaid")
    expect(serverReport.idOf(mintShortlink)).toBe("flow:mint-shortlink")
    expect(serverReport.idOf(appendDiagram)).toBe("flow:append-diagram")
    expect(serverReport.idOf(findDiagram)).toBe("flow:find-diagram")
    expect(serverReport.idOf(listDiagrams)).toBe("flow:list-diagrams")
    expect(serverReport.idOf(listStoredDiagrams)).toBe("flow:list-stored-diagrams")
    expect(cliReport.idOf(deleteExpiredDiagrams)).toBe("flow:delete-expired-diagrams")
    expect(serverReport.idOf(diagramDatabase)).toBe("atom:diagram-database")
    expect(serverReport.idOf(cleanup)).toBe("atom:cleanup")
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-diagram",
      to: "flow:append-diagram",
      kind: "depends-on",
      key: "appendDiagram",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:append-diagram",
      to: "atom:diagram-database",
      kind: "depends-on",
      key: "diagramDatabase",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-diagram",
      to: "flow:render-svg",
      kind: "depends-on",
      key: "renderSvg",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-svg",
      to: "flow:render-d2",
      kind: "depends-on",
      key: "renderD2",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-d2",
      to: "atom:d2-worker",
      kind: "depends-on",
      key: "d2Worker",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-svg",
      to: "flow:render-mermaid",
      kind: "depends-on",
      key: "renderMermaid",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-mermaid",
      to: "atom:mermaid",
      kind: "depends-on",
      key: "mermaid",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:render-diagram",
      to: "flow:mint-shortlink",
      kind: "depends-on",
      key: "mintShortlink",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:mint-shortlink",
      to: "atom:ids",
      kind: "depends-on",
      key: "ids",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:read-diagram",
      to: "flow:find-diagram",
      kind: "depends-on",
      key: "findDiagram",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:find-diagram",
      to: "atom:diagram-database",
      kind: "depends-on",
      key: "diagramDatabase",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:list-diagrams",
      to: "flow:list-stored-diagrams",
      kind: "depends-on",
      key: "listStoredDiagrams",
    })
    expect(serverReport.edges).toContainEqual({
      from: "flow:list-stored-diagrams",
      to: "atom:diagram-database",
      kind: "depends-on",
      key: "diagramDatabase",
    })
    expect(cliReport.edges).toContainEqual({
      from: "flow:purge-expired",
      to: "flow:delete-expired-diagrams",
      kind: "depends-on",
      key: "deleteExpiredDiagrams",
    })
    expect(cliReport.edges).toContainEqual({
      from: "flow:delete-expired-diagrams",
      to: "atom:diagram-database",
      kind: "depends-on",
      key: "diagramDatabase",
    })
    expect(serverReport.edges).toContainEqual({
      from: "atom:diagram-database",
      to: "atom:database",
      kind: "depends-on",
      key: "database",
    })
    expect(serverReport.edges).toContainEqual({
      from: "atom:database",
      to: "tag:mmshort.data-file",
      kind: "reads-tag",
      key: "path",
      mode: "required",
    })
    expect(serverReport.edges).toContainEqual({
      from: "root:jobs:cleanup",
      to: "atom:cleanup",
      kind: "resolves",
    })
    expect(serverReport.edges).toContainEqual({
      from: "atom:cleanup",
      to: "tag:scheduler.backend",
      kind: "reads-tag",
      key: "backend",
      mode: "required",
    })
    expect(serverReport.nodes.some(({ id }) => id === "flow:purge-expired")).toBe(false)
    expect(serverReport.unknowns).toContainEqual({ from: "atom:cleanup", reason: "factory-body" })
    expect(cliReport.edges).toContainEqual({
      from: "root:cli:purge",
      to: "flow:purge-expired",
      kind: "executes",
    })
    expect(cliReport.unknowns).toContainEqual({ from: "flow:purge-expired", reason: "factory-body" })
  })
})
