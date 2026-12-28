# OfflineSync

OfflineSync handles event admission and order pickup when the network drops. Each browser station keeps its assignments and pending scans locally. On reconnect, the server records each accepted operation once, even if a device resends it after losing the response.

| Interface | Use |
| --- | --- |
| `/` | Create an event or pickup session, assign gates or desks, issue codes, reconcile devices and export the final report. |
| `/gate` | Scan or enter a ticket code. The station admits its own tickets, redirects visitors at another gate and recognizes repeats while offline. |
| `/pickup` | Look up an order, verify the package and confirm the handover. A lookup alone leaves the order available for collection. |
| `/lab` | Replay failures and compare admission policies in a deterministic C++ simulator. Sign in through the organizer first. |

## Run locally

Use Node.js 22.24 or a later 22.x release, npm, CMake 3.24 or later, and C and C++20 compilers. On Windows, use a Visual Studio Developer PowerShell with the C++ desktop workload. The first configure downloads pinned dependencies.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
npm ci --prefix web
npm run build --prefix web
```

On Linux or macOS, start the organizer from the repository root.

```sh
LAB_EXECUTABLE="$PWD/build/offline-sync" node live/start.mjs
```

On Windows, run `Start Admissions.cmd` after building. Open **http://127.0.0.1:8090** and create the organizer password. Pair stations while connected. For devices on a venue network, set `ADMISSIONS_ORIGIN` to their shared HTTPS origin, `ADMISSIONS_BIND` to the listening address, and `ADMISSIONS_TLS_CERT` and `ADMISSIONS_TLS_KEY` to the certificate and key paths before starting the organizer.

## Storage and verification

The organizer uses SQLite. Set `ADMISSIONS_DATA_DIR` to choose a data directory. The maintenance command creates a verified backup at a new path.

```sh
node live/maintenance.mjs backup before-event.sqlite
ctest --test-dir build -C Release --output-on-failure
```

The live transaction rules and offline decision policy are C++ compiled to WebAssembly. Their runtime modules ship in `live/modules`. The simulator also builds as a native executable. Run `build/offline-sync compare scenarios/double_entry.json` to see how the three policies handle one ticket presented at two disconnected gates. With the Visual Studio generator, the executable is `build\Release\offline-sync.exe`.

GitHub Actions exercises the native simulator, PostgreSQL concurrency, HTTP routes and Chrome browser workflows for both admissions and pickup. [CI workflow](.github/workflows/ci.yml)

## License

The project's original code is available under the MIT License. Bundled components retain their respective notices. [MIT License](LICENSE) · [Third-party notices](third-party/)
