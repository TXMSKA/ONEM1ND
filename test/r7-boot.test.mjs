import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Server } from "node:http";
import { posix } from "node:path";
import test from "node:test";
import { BROWSER_STATIC_FILES } from "../engine/service/http.mjs";
import { createGuiFixture } from "./gui-fixture.mjs";

test("the fixture serves every browser asset listed by the service", async (t) => {
  // Capture the fixture's request handler without opening either listener.
  let handleRequest;
  t.mock.method(Server.prototype, "listen", function (_port, _host, ready) {
    handleRequest ??= this.listeners("request")[0];
    ready();
    return this;
  });
  t.mock.method(Server.prototype, "address", () => ({ port: 8080 }));
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());

  const { host, hostname } = new URL(fixture.origin);
  const missing = [];
  for (const name of BROWSER_STATIC_FILES) {
    const request = { method: "GET", url: `/app/${name}`, headers: { host }, socket: { remoteAddress: hostname } };
    let status;
    await handleRequest(request, {
      writeHead(code) { status = code; },
      end() {},
    });
    if (status !== 200) missing.push({ name, status });
  }
  assert.deepEqual(missing, []);
});

test("the service lists every relative module imported by main.mjs", async () => {
  const app = new URL("../gui/app/", import.meta.url);
  const modules = new Set(["main.mjs"]);
  for (const name of modules) {
    const source = await readFile(new URL(name, app), "utf8");
    const imports = /^[ \t]*import\b[^;"'()]*?\bfrom\s*["'](\.{1,2}\/[^"']+\.mjs)["']/gm;
    for (const [, specifier] of source.matchAll(imports)) {
      const imported = posix.join(posix.dirname(name), specifier);
      assert.ok(BROWSER_STATIC_FILES.includes(imported), `${name} imports unlisted ${specifier}`);
      modules.add(imported);
    }
  }
});
