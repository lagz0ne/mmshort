import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { atom, tags } from "@pumped-fn/lite"
import { dataFile } from "../domain/contracts"

type SqlParameter = number | string

interface SqlStatement {
  get(...parameters: SqlParameter[]): unknown
  all(...parameters: SqlParameter[]): unknown[]
}

interface SqlDatabase {
  exec(sql: string): void
  prepare(sql: string): SqlStatement
}

export const database = atom({
  keepAlive: true,
  deps: { path: tags.required(dataFile) },
  factory: async (ctx, { path }): Promise<SqlDatabase> => {
    mkdirSync(dirname(path), { recursive: true })
    const { Database } = await import("bun:sqlite")
    const client = new Database(path, { create: true, strict: true })
    ctx.cleanup((target) => target.close(), client)
    client.exec("PRAGMA busy_timeout = 5000")
    client.exec("PRAGMA journal_mode = WAL")
    return {
      exec: (sql) => client.exec(sql),
      prepare: (sql) => {
        const statement = client.prepare<unknown, SqlParameter[]>(sql)
        return {
          get: (...parameters) => statement.get(...parameters),
          all: (...parameters) => statement.all(...parameters),
        }
      },
    }
  },
})
