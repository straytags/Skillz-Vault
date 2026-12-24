import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
let desktopBuild = false;

for (const arg of args) {
  if (arg === "--desktop") {
    desktopBuild = true;
    continue;
  }
  console.error(`Unknown argument: ${arg}`);
  console.error("Usage: node scripts/build-next.mjs [--desktop]");
  process.exit(2);
}

const nextEnvPath = join(rootDir, "next-env.d.ts");
const backupDir = mkdtempSync(join(tmpdir(), "skillzvault-next-env-"));
const backupPath = join(backupDir, "next-env.d.ts");
const hasNextEnv = existsSync(nextEnvPath);

if (hasNextEnv) {
  copyFileSync(nextEnvPath, backupPath);
}

try {
  const env = { ...process.env };
  if (desktopBuild) {
    env.TAURI_BUILD = "true";
  }

  const command = process.platform === "win32" ? "cmd.exe" : "next";
  const commandArgs = process.platform === "win32" ? ["/d", "/s", "/c", "next build"] : ["build"];
  const result = spawnSync(command, commandArgs, {
    cwd: rootDir,
    env,
    stdio: "inherit",
    shell: false,
    windowsHide: true,
  });

  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exitCode = result.status ?? 1;
} finally {
  if (hasNextEnv && existsSync(backupPath)) {
    copyFileSync(backupPath, nextEnvPath);
  }
  rmSync(backupDir, { recursive: true, force: true });
}
