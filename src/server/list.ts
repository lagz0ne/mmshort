import { route } from "@pumped-fn/pumped/meta"

export { listDiagrams as default } from "~/domain/flows"

export const meta = route({ method: "GET", path: "/list" })
