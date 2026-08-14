import { atom, flow } from "@pumped-fn/lite"
import {
  diagramDraftSchema,
  diagramIdentitiesSchema,
  diagramSchema,
  diagramsSchema,
  expiryInputSchema,
  optionalDiagramSchema,
  storedDiagramInputSchema,
} from "./contracts"
import { database } from "../transport/database"

export const diagramDatabase = atom({
  keepAlive: true,
  deps: { database },
  factory: (_ctx, { database }) => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS diagrams (
        shortlink TEXT NOT NULL,
        version INTEGER NOT NULL,
        format TEXT NOT NULL CHECK (format IN ('mermaid', 'd2')),
        source TEXT NOT NULL,
        svg TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (shortlink, version)
      ) STRICT
    `)
    database.exec("CREATE INDEX IF NOT EXISTS diagrams_expires_at ON diagrams (expires_at)")
    return database
  },
})

export const appendDiagram = flow({
  name: "appendDiagram",
  parse: (raw) => diagramDraftSchema.parse(raw),
  deps: { diagramDatabase },
  factory: (ctx, { diagramDatabase }) => {
    const { shortlink, format, source, svg, createdAt, expiresAt } = ctx.input
    return diagramSchema.parse(
      diagramDatabase
        .prepare(`
          INSERT INTO diagrams (shortlink, version, format, source, svg, created_at, expires_at)
          SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, ?, ?, ?
          FROM diagrams
          WHERE shortlink = ?
          RETURNING
            shortlink,
            version,
            format,
            source,
            svg,
            created_at AS createdAt,
            expires_at AS expiresAt
        `)
        .get(
          shortlink,
          format,
          source,
          svg,
          createdAt.getTime(),
          expiresAt.getTime(),
          shortlink
        )
    )
  },
})

export const findDiagram = flow({
  name: "findDiagram",
  parse: (raw) => storedDiagramInputSchema.parse(raw),
  deps: { diagramDatabase },
  factory: (ctx, { diagramDatabase }) =>
    optionalDiagramSchema.parse(
      ctx.input.version === undefined
        ? diagramDatabase
            .prepare(`
              SELECT
                shortlink,
                version,
                format,
                source,
                svg,
                created_at AS createdAt,
                expires_at AS expiresAt
              FROM diagrams
              WHERE shortlink = ?
              ORDER BY version DESC
              LIMIT 1
            `)
            .get(ctx.input.shortlink)
        : diagramDatabase
            .prepare(`
              SELECT
                shortlink,
                version,
                format,
                source,
                svg,
                created_at AS createdAt,
                expires_at AS expiresAt
              FROM diagrams
              WHERE shortlink = ? AND version = ?
            `)
            .get(ctx.input.shortlink, ctx.input.version)
    ),
})

export const listStoredDiagrams = flow({
  name: "listStoredDiagrams",
  deps: { diagramDatabase },
  factory: (_ctx, { diagramDatabase }) =>
    diagramsSchema.parse(
      diagramDatabase
        .prepare(`
          SELECT
            current.shortlink,
            current.version,
            current.format,
            current.source,
            current.svg,
            current.created_at AS createdAt,
            current.expires_at AS expiresAt
          FROM diagrams AS current
          WHERE current.version = (
            SELECT MAX(candidate.version)
            FROM diagrams AS candidate
            WHERE candidate.shortlink = current.shortlink
          )
          ORDER BY current.shortlink
        `)
        .all()
    ),
})

export const deleteExpiredDiagrams = flow({
  name: "deleteExpiredDiagrams",
  parse: (raw) => expiryInputSchema.parse(raw),
  deps: { diagramDatabase },
  factory: (ctx, { diagramDatabase }) =>
    diagramIdentitiesSchema
      .parse(
        diagramDatabase
          .prepare(`
            DELETE FROM diagrams
            WHERE expires_at <= ?
            RETURNING shortlink, version
          `)
          .all(ctx.input.getTime())
      )
      .map(({ shortlink, version }) => `${shortlink}/v${version}`)
      .sort(),
})
