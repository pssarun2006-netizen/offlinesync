import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dataDirectory } from "./config.mjs";
const flag = "--experimental-wasm-exnref";
if (
  process.versions.node.startsWith("22.") &&
  !process.execArgv.includes(flag)
) {
  const child = spawn(
    process.execPath,
    [...process.execArgv, flag, ...process.argv.slice(1)],
    { stdio: "inherit", windowsHide: true },
  );
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => child.kill(sig));
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  const { createAdmissions } = await import("./http.mjs");
  const port = Number(process.env.ADMISSIONS_PORT || 8090),
    host = process.env.ADMISSIONS_BIND || "127.0.0.1";
  const origin = process.env.ADMISSIONS_ORIGIN || "http://127.0.0.1:" + port;
  const directory = dataDirectory();
  const tls = process.env.ADMISSIONS_TLS_CERT
    ? {
        cert: await readFile(process.env.ADMISSIONS_TLS_CERT),
        key: await readFile(process.env.ADMISSIONS_TLS_KEY),
        passphrase: process.env.ADMISSIONS_TLS_KEY_PASSPHRASE,
      }
    : undefined;
  if (
    !["127.0.0.1", "::1", "localhost"].includes(host) &&
    (!tls || !origin.startsWith("https://"))
  )
    throw Error(
      "Set HTTPS origin, certificate and key for network-accessible gates",
    );
  const server = await createAdmissions({
    directory,
    origin,
    tls,
    bootstrapPassword: process.env.ADMISSIONS_ADMIN_PASSWORD,
  });
  server.listen(port, host, () =>
    console.log(
      "OfflineSync Admissions: " +
        origin +
        "\nGate station: " +
        origin +
        "/gate\nData: " +
        directory,
    ),
  );
  for (const sig of ["SIGINT", "SIGTERM"])
    process.once(sig, () => server.close());
}
