import { flow, tags, typed } from "@pumped-fn/lite"
import {
  baseUrl,
  clock,
  readInputSchema,
  renderInputSchema,
  ttlMinutes,
  type Diagram,
  type Fault,
} from "./contracts"
import { mintShortlink } from "./ids"
import { renderSvg } from "./renderer"
import { appendDiagram, deleteExpiredDiagrams, findDiagram, listStoredDiagrams } from "./store"

function linksFor(base: string, diagram: Diagram) {
  return {
    shortlink: diagram.shortlink,
    version: diagram.version,
    url: `${base}/d?s=${diagram.shortlink}&v=${diagram.version}`,
    expiresAt: diagram.expiresAt,
  }
}

export const renderDiagram = flow({
  name: "renderDiagram",
  parse: (raw) => renderInputSchema.parse(raw),
  faults: typed<Fault>(),
  deps: {
    appendDiagram,
    renderSvg,
    mintShortlink,
    clock: tags.required(clock),
    base: tags.required(baseUrl),
    ttl: tags.required(ttlMinutes),
  },
  factory: async (ctx, { appendDiagram, renderSvg, mintShortlink, clock, base, ttl }) => {
    const format = ctx.input.format ?? "mermaid"
    const render = await renderSvg.exec({ input: { source: ctx.input.source, format } })
    if (!render.ok) return ctx.fail({ kind: "invalid-source", message: render.message })

    const createdAt = clock.now()
    const diagram = await appendDiagram.exec({
      input: {
        shortlink: ctx.input.shortlink ?? (await mintShortlink.exec()),
        format,
        source: ctx.input.source,
        svg: render.svg,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + ttl * 60_000),
      },
    })

    return linksFor(base, diagram)
  },
})

export const readDiagram = flow({
  name: "readDiagram",
  parse: (raw) => readInputSchema.parse(raw),
  faults: typed<Fault>(),
  deps: { findDiagram },
  factory: async (ctx, { findDiagram }) => {
    const diagram = await findDiagram.exec({ input: { shortlink: ctx.input.s, version: ctx.input.v } })
    if (diagram === undefined) {
      return ctx.fail({ kind: "not-found", shortlink: ctx.input.s, version: ctx.input.v })
    }
    return diagram
  },
})

export const listDiagrams = flow({
  name: "listDiagrams",
  deps: { listStoredDiagrams, base: tags.required(baseUrl) },
  factory: async (_ctx, { listStoredDiagrams, base }) =>
    (await listStoredDiagrams.exec()).map((diagram) => linksFor(base, diagram)),
})

export const purgeExpired = flow({
  name: "purgeExpired",
  deps: { deleteExpiredDiagrams, clock: tags.required(clock) },
  factory: async (_ctx, { deleteExpiredDiagrams, clock }) => ({
    dropped: await deleteExpiredDiagrams.exec({ input: clock.now() }),
  }),
})
