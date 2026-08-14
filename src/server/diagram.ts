import { route } from "@pumped-fn/pumped/meta"

export { readDiagram as default } from "~/domain/flows"

export const meta = route({ method: "GET", path: "/d" })
