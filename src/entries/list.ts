import { command, entry, route } from "@pumped-fn/pumped"
import { listDiagrams } from "~/domain/flows"

export default entry({
  flow: listDiagrams,
  tags: [
    route({ method: "GET", path: "/list" }),
    command({ name: "list", description: "List the newest version of every shortlink" }),
  ],
})
