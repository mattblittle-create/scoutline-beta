import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

if (process.env.VERCEL_ENV === "production") {
  const require = createRequire(import.meta.url);
  const migration = spawnSync(process.execPath, [
    require.resolve("prisma/build/index.js"),
    "migrate",
    "deploy",
  ], { stdio: "inherit" });
  if (migration.error) throw migration.error;
  process.exitCode = migration.status ?? 1;
}
