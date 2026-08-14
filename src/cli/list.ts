import { command } from "@pumped-fn/pumped/meta"

export { listDiagrams as default } from "~/domain/flows"

export const meta = command({ name: "list", description: "List the newest version of every shortlink" })
