import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request as forward } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import { createAdmissions } from "../live/http.mjs";

const listen = async (server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
};
const stop = async (server) => {
  const done = once(server, "close");
  server.close();
  server.closeAllConnections();
  await done;
};
for (const workflow of ["admissions", "pickup"])
  test(
    `${workflow} reconciles one offline operation across two stations and a server restart`,
    { timeout: 180000 },
    async () => {
      const pickup = workflow === "pickup";
      const stationPath = pickup ? "/pickup" : "/gate";
      const codeLabel = pickup ? "Pickup code" : "Ticket code";
      const lookupButton = pickup ? "Look up order" : "Check ticket";
      const directory = await mkdtemp(join(tmpdir(), "admissions-browser-"));
      let upstream,
        app,
        browser,
        drop = false,
        withhold = false,
        ackLost;
      const lostResponse = new Promise((resolve) => {
        ackLost = resolve;
      });
      const sent = [];
      // A test-only transport prevents the committed response from reaching the gate.
      const proxy = createServer(async (req, res) => {
        try {
          const chunks = [];
          for await (const part of req) chunks.push(part);
          const body = Buffer.concat(chunks);
          const headers = { ...req.headers };
          delete headers.connection;
          delete headers["transfer-encoding"];
          if (
            withhold &&
            req.url === "/api/gate/sync" &&
            JSON.parse(body.toString()).operations.length
          ) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end('{"error":"Link down"}');
            return;
          }
          const r = await new Promise((ok, fail) => {
            const client = forward(
              upstream + req.url,
              { method: req.method, headers },
              ok,
            );
            client.on("error", fail);
            client.end(body);
          });
          const pieces = [];
          for await (const part of r) pieces.push(part);
          const bytes = Buffer.concat(pieces);
          if (req.url === "/api/gate/sync") {
            const ops = JSON.parse(body.toString()).operations;
            if (ops.length) {
              sent.push(ops);
              if (drop) {
                drop = false;
                withhold = true;
                res.destroy();
                ackLost();
                return;
              }
            }
          }
          const out = { ...r.headers };
          delete out["transfer-encoding"];
          delete out.connection;
          res.writeHead(r.statusCode, out);
          res.end(bytes);
        } catch {
          if (!res.destroyed) {
            res.writeHead(503);
            res.end();
          }
        }
      });
      const port = await listen(proxy),
        origin = "http://127.0.0.1:" + port;
      const start = async () => {
        app = await createAdmissions({ directory, origin });
        upstream = "http://127.0.0.1:" + (await listen(app));
      };
      try {
        await start();
        browser = await chromium.launch({
          channel: "chrome",
          executablePath: process.env.BROWSER_EXECUTABLE,
          headless: true,
        });
        const org = await browser.newContext(),
          admin = await org.newPage();
        const password = "event-" + randomBytes(16).toString("hex");
        assert.equal(
          (await admin.goto(origin)).status(),
          200,
          "Organizer shell must load through the proxy",
        );
        await admin.getByLabel("Organizer password").fill(password);
        await admin.getByRole("button", { name: "Create organizer" }).click();
        await admin.getByLabel("Workflow").selectOption(workflow);
        await admin
          .getByLabel(pickup ? "Pickup session name" : "Event name")
          .fill("Autumn session");
        await admin
          .getByRole("button", {
            name: pickup ? "Create pickup session" : "Create event",
            exact: true,
          })
          .click();
        for (const name of ["North", "South"]) {
          await admin.getByLabel(pickup ? "Desk name" : "Gate name").fill(name);
          await admin
            .getByRole("button", { name: pickup ? "Add desk" : "Add gate" })
            .click();
          await admin.locator(".gate-row").filter({ hasText: name }).waitFor();
        }
        if (pickup)
          await admin.getByLabel("Package reference").fill("Shelf B-17");
        await admin
          .getByLabel(pickup ? "Order reference" : "Ticket label")
          .fill(pickup ? "Order 047" : "Guest pass");
        await admin
          .getByRole("button", {
            name: pickup ? "Register order" : "Issue tickets",
          })
          .click();
        await admin.locator(".ticket img").waitFor();
        const code = await admin.locator(".ticket code").innerText();
        const qr = await admin.locator(".ticket img").getAttribute("src");
        assert.match(code, /^OSL-[a-f0-9]{32}$/);
        assert.match(qr, /^data:image\/png/);
        await admin
          .getByRole("button", {
            name: pickup ? "Back to pickup" : "Back to event",
          })
          .click();
        await admin
          .getByRole("button", {
            name: pickup ? "Open pickup" : "Open admissions",
          })
          .click();
        await admin
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
        await admin.getByRole("button", { name: "Pair North" }).click();
        const northCode = await admin.locator("[data-pair-code]").innerText();
        await admin.getByRole("button", { name: "Pair South" }).click();
        await admin.waitForFunction(
          (prev) =>
            document.querySelector("[data-pair-code]")?.textContent !== prev,
          northCode,
        );
        const southCode = await admin.locator("[data-pair-code]").innerText();
        async function enroll(pair, name) {
          const ctx = await browser.newContext();
          const p = await ctx.newPage();
          await p.goto(origin + stationPath);
          await p
            .getByLabel(pickup ? "Desk pairing code" : "Gate pairing code")
            .fill(pair);
          await p.getByRole("button", { name: "Pair device" }).click();
          try {
            await p
              .getByRole("heading", { name, exact: true })
              .waitFor({ timeout: 12000 });
          } catch (e) {
            throw Error(
              "Gate enrollment failed: " +
                (await p.locator("body").innerText()),
              { cause: e },
            );
          }
          await p.evaluate(() => navigator.serviceWorker.ready);
          return [ctx, p];
        }
        const [north, initial] = await enroll(northCode, "North"),
          [south, wrong] = await enroll(southCode, "South");
        assert.equal(
          (await north.request.get(origin + "/api/events")).status(),
          401,
        );
        await wrong.getByLabel(codeLabel, { exact: true }).fill(code);
        await wrong.getByRole("button", { name: lookupButton }).click();
        await wrong.getByText("Redirect to North", { exact: true }).waitFor();

        await north.setOffline(true);
        await initial.close();
        const gate = await north.newPage();
        await gate.goto(origin + stationPath);
        await gate
          .getByRole("heading", { name: "North", exact: true })
          .waitFor();
        await gate
          .getByLabel(codeLabel, { exact: true })
          .fill("OSL-" + "0".repeat(32));
        await gate.getByRole("button", { name: lookupButton }).click();
        await gate
          .getByText(
            pickup ? "Order not recognized" : "Ticket not recognized",
            { exact: true },
          )
          .waitFor();
        // Drive the actual camera decoder with pixels from the printed QR.
        await gate.evaluate(async (image) => {
          const canvas = document.createElement("canvas");
          canvas.width = 400;
          canvas.height = 400;
          const ctx = canvas.getContext("2d"),
            img = new Image();
          img.src = image;
          await img.decode();
          const draw = () => {
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, 400, 400);
            ctx.drawImage(img, 40, 40, 320, 320);
          };
          draw();
          Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
            value: async () => {
              const stream = canvas.captureStream(10);
              const timer = setInterval(draw, 100);
              stream
                .getTracks()[0]
                .addEventListener("ended", () => clearInterval(timer));
              return stream;
            },
          });
        }, qr);
        await gate.getByRole("button", { name: "Start camera" }).click();
        if (pickup) {
          await gate.getByText("Order 047 · Package Shelf B-17").waitFor();
          assert.equal(
            await gate.locator(".metrics strong").first().innerText(),
            "0",
          );
          await gate.getByRole("button", { name: "Cancel lookup" }).click();
          await gate.getByLabel(codeLabel, { exact: true }).fill(code);
          await gate.getByRole("button", { name: lookupButton }).click();
          await gate.getByRole("button", { name: "Confirm handover" }).click();
          await gate
            .getByText("Collection recorded", { exact: true })
            .waitFor();
        } else {
          await gate.getByText("Admit", { exact: true }).waitFor();
          await gate.getByRole("button", { name: "Stop camera" }).click();
        }
        await gate.reload();
        await gate.getByLabel(codeLabel, { exact: true }).fill(code);
        await gate.getByRole("button", { name: lookupButton }).click();
        await gate
          .getByText(pickup ? "Already collected" : "Already admitted", {
            exact: true,
          })
          .waitFor();
        const event = new URL(admin.url()).searchParams.get("event");
        const detail = async () =>
          await (await org.request.get(origin + "/api/events/" + event)).json();
        assert.equal((await detail()).admitted, 0);

        drop = true;
        await north.setOffline(false);
        await gate.getByRole("button", { name: "Sync now" }).click();
        await Promise.race([
          lostResponse,
          new Promise((_, reject) => {
            const t = setTimeout(
              () => reject(Error("No gate upload reached the fault transport")),
              15000,
            );
            t.unref();
          }),
        ]);
        assert.equal((await detail()).admitted, 1);
        assert.equal(
          await gate.locator(".metrics strong").nth(1).innerText(),
          "1",
        );
        await stop(app);
        await start();
        withhold = false;
        await gate.getByRole("button", { name: "Sync now" }).click();
        await gate.waitForFunction(
          () =>
            document.querySelectorAll(".metrics strong")[1]?.textContent ===
            "0",
        );
        assert.deepEqual(sent[1], sent[0]);
        assert.equal((await detail()).admitted, 1);
        await admin
          .getByRole("button", { name: pickup ? "Stop pickup" : "Stop entry" })
          .click();
        await admin
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
        await admin
          .getByRole("button", {
            name: pickup ? "Finalize pickup" : "Finalize event",
          })
          .click();
        await admin
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
        await admin
          .getByText(pickup ? "Each paired desk must sync and finish first" : "Each paired gate must sync and finish first")
          .waitFor();
        await admin
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        for (const station of [gate, wrong]) {
          await station
            .getByRole("button", {
              name: pickup ? "Finish desk" : "Finish gate",
              exact: true,
            })
            .click();
          await station.getByRole("button", { name: "Confirm finish" }).click();
          await station.getByText("Reconciled", { exact: true }).waitFor();
        }
        await admin
          .getByRole("button", {
            name: pickup ? "Finalize pickup" : "Finalize event",
          })
          .click();
        await admin
          .getByRole("button", { name: "Confirm", exact: true })
          .click();
        await admin.locator(".pill.closed").waitFor();
        assert.equal((await detail()).admitted, 1);
        assert.equal((await detail()).state, "closed");
        const csv = await (
          await org.request.get(
            origin +
              "/api/events/" +
              event +
              (pickup ? "/collections" : "/attendance"),
          )
        ).text();
        assert.match(csv, pickup ? /Shelf B-17/ : /Guest pass/);
        assert.match(csv, pickup ? /Collected/ : /accepted/);
        await admin
          .getByRole("button", { name: "Live checks", exact: true })
          .click();
        await admin.getByRole("button", { name: "Run live checks" }).click();
        await admin
          .getByRole("heading", { name: "PASS", exact: true })
          .waitFor();
        await admin.getByRole("link", { name: "Open simulation lab" }).click();
        await admin.getByText("Single-admission rule broken").waitFor();
        await admin.goto(origin);
        await admin.getByRole("button", { name: "Sign out" }).click();
        await admin
          .getByRole("heading", { name: "Sign in", exact: true })
          .waitFor();
        assert.equal(
          (await org.request.get(origin + "/api/events")).status(),
          401,
        );
        await north.close();
        await south.close();
        await org.close();
      } finally {
        if (browser) await browser.close();
        if (app?.listening) await stop(app);
        await stop(proxy);
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
