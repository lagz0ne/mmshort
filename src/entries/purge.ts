import { command, entry, schedule } from "@pumped-fn/pumped"
import { purgeExpired } from "~/domain/flows"

export default entry({
  flow: purgeExpired,
  tags: [
    command({ name: "purge", description: "Drop expired diagram versions now" }),
    schedule({ name: "cleanup", cron: "*/5 * * * *" }),
  ],
})
