import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sdk = process.env.WASI_SDK_PATH;
if (!sdk) throw Error("Set WASI_SDK_PATH to WASI SDK 33 or later");
const suffix = process.platform === "win32" ? ".exe" : "";
const clang =
  process.env.LIVE_CLANG || path.join(sdk, "bin", "clang++" + suffix);
const sys = path.join(sdk, "share", "wasi-sysroot");
const clangVersion = readdirSync(path.join(sdk, "lib", "clang")).sort(
  (a, b) => parseInt(b) - parseInt(a),
)[0];
const includes = [
  process.env.NLOHMANN_INCLUDE_DIR,
  ...["build", "build-msvc", "build-wasi"].map((dir) =>
    path.join(root, dir, "_deps/json-src/single_include"),
  ),
];
const json = includes.find(
  (dir) => dir && existsSync(path.join(dir, "nlohmann", "json.hpp")),
);
if (!json)
  throw Error("Configure the CMake project first, or set NLOHMANN_INCLUDE_DIR");
mkdirSync(path.join(root, "live/modules"), { recursive: true });
const common = [
  "--driver-mode=g++",
  "--target=wasm32-wasip1",
  "--sysroot=" + sys,
  "-resource-dir=" + path.join(sdk, "lib", "clang", clangVersion),
  "-std=c++20",
  "-O2",
  "-Iinclude",
  "-Wl,--strip-all",
];
if (process.env.LIVE_LINKER) common.push("-fuse-ld=" + process.env.LIVE_LINKER);
function compile(args) {
  const r = spawnSync(clang, [...common, ...args], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status || 1);
}
compile([
  "-nostdlib",
  "-Wl,--no-entry",
  "-Wl,--export=gate_decision",
  "live/policy.cpp",
  "-o",
  "live/modules/gate-policy.wasm",
]);
compile([
  "-fwasm-exceptions",
  "-mllvm",
  "-wasm-use-legacy-eh=false",
  "-static",
  "-mexec-model=reactor",
  "-Wl,-z,stack-size=1048576",
  "-Wl,--export=live_alloc",
  "-Wl,--export=live_free",
  "-Wl,--export=live_command",
  "-I" + json,
  "-isystem",
  path.join(sys, "include/wasm32-wasip1/eh/c++/v1"),
  "-isystem",
  path.join(sys, "include/c++/v1"),
  "-L" + path.join(sys, "lib/wasm32-wasip1/eh"),
  "live/domain.cpp",
  "-lc++",
  "-lc++abi",
  "-lunwind",
  "-o",
  "live/modules/admissions.wasm",
]);
