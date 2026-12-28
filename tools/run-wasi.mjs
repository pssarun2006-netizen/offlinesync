import { WASI } from "node:wasi";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Node 22 gates standard WebAssembly exception handling behind this flag.
const exceptionFlag = "--experimental-wasm-exnref";
if (
  process.versions.node.startsWith("22.") &&
  !process.execArgv.includes(exceptionFlag)
) {
  const child = spawnSync(
    process.execPath,
    [...process.execArgv, exceptionFlag, ...process.argv.slice(1)],
    { stdio: "inherit", windowsHide: true },
  );
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}

const [modulePath, ...args] = process.argv.slice(2);
if (!modulePath)
  throw new Error("Usage: node tools/run-wasi.mjs module.wasm [arguments]");
const temp = await mkdtemp(join(tmpdir(), "offline-sync-wasi-"));
try {
  const wasi = new WASI({
    version: "preview1",
    args: ["offline-sync", ...args],
    env: { TMPDIR: "/tmp" },
    preopens: { ".": process.cwd(), "/tmp": temp },
    returnOnExit: true,
  });
  const mod = await WebAssembly.compile(await readFile(modulePath));
  const instance = await WebAssembly.instantiate(mod, wasi.getImportObject());
  process.exitCode = wasi.start(instance);
} finally {
  await rm(temp, { recursive: true, force: true });
}
