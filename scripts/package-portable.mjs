import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { library: { type: "string" } } });
if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Portable packaging requires Windows x64.");
}

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const maxLibraryBytes = 300 * 1024 * 1024;
const footerMagic = "SVLIB001";
const footerBytes = 16;

async function libraryRange(path) {
  const library = await open(path);
  try {
    const info = await library.stat();
    if (!info.isFile()) throw new Error("The library input must be a file.");

    const signature = Buffer.alloc(4);
    await library.read(signature, 0, signature.length, 0);
    let start = 0;
    let size = info.size;

    if (signature.toString("ascii", 0, 2) === "MZ" && info.size >= footerBytes) {
      const footer = Buffer.alloc(footerBytes);
      await library.read(footer, 0, footer.length, info.size - footerBytes);
      if (footer.toString("ascii", 0, 8) !== footerMagic) {
        throw new Error("The selected portable EXE does not contain a starter library.");
      }
      size = Number(footer.readBigUInt64LE(8));
      start = info.size - footerBytes - size;
      if (start < 4 || size > maxLibraryBytes) throw new Error("Invalid embedded library size.");
      signature.fill(0);
      await library.read(signature, 0, signature.length, start);
    }

    if (size < 22 || size > maxLibraryBytes || signature.readUInt32LE() !== 0x04034b50) {
      throw new Error("Supply a prepared ZIP or a Skillz Vault EXE with an embedded library of at most 300 MiB.");
    }
    return { start, size };
  } finally {
    await library.close();
  }
}

const library = values.library ? await libraryRange(values.library) : null;

const env = { ...process.env };
delete env.SKILLZVAULT_LIBRARY_ARCHIVE;
const build = spawnSync("cmd.exe", ["/d", "/s", "/c", "corepack pnpm portable:build"], {
  cwd: root,
  env,
  stdio: "inherit",
  windowsHide: true,
});
if (build.error) throw build.error;
if (build.status !== 0) throw new Error(`Portable build failed (exit ${build.status}).`);

const outputRoot = join(root, ".TEMP", "portable");
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(join(outputRoot, `${version}-`));
const binary = join(root, "src-tauri", "target", "release", "SkillzVaultPortable.exe");
const appName = `SkillzVault_${version}_x64_portable.exe`;
const names = [appName];
await copyFile(binary, join(output, appName));

if (values.library && library) {
  const bundledName = `SkillzVault_${version}_x64_portable_with_starter_skills.exe`;
  const destination = join(output, bundledName);
  await copyFile(binary, destination);
  await pipeline(
    createReadStream(values.library, { start: library.start, end: library.start + library.size - 1 }),
    createWriteStream(destination, { flags: "a" }),
  );
  const footer = Buffer.alloc(footerBytes);
  footer.write(footerMagic);
  footer.writeBigUInt64LE(BigInt(library.size), 8);
  await appendFile(destination, footer);
  names.push(bundledName);
}

const checksums = [];
for (const name of names) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(join(output, name))) hash.update(chunk);
  checksums.push(`${hash.digest("hex")}  ${name}`);
}
await writeFile(join(output, "SHA256SUMS.txt"), checksums.join("\n") + "\n");
for (const name of [...names, "SHA256SUMS.txt"]) console.log(join(output, name));
