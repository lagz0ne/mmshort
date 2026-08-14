import { scheduler } from "@pumped-fn/lite-extension-scheduler"
import { purgeExpired } from "~/domain/flows"

export default scheduler.schedule({
  name: "cleanup",
  cadence: { cron: "*/5 * * * *" },
  flow: purgeExpired,
  input: () => undefined,
})
