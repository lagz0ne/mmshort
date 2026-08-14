import { command } from "@pumped-fn/pumped/meta"

export { purgeExpired as default } from "~/domain/flows"

export const meta = command({ name: "purge", description: "Drop expired diagram versions now" })
