if (process.env.MMSHORT_D2_WORKER_LINK === "1") new Worker("./d2-compiled-worker.ts")

await import("../dist/server.mjs")
