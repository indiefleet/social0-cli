/** A pseudo-terminal nobody gave a size reports 0 columns. */

import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT, home, requests, server } from "./cli-harness.js";
import type { AddressInfo } from "node:net";

const hasScript = spawnSync("script", ["--version"]).status === 0;

it.skipIf(!hasScript)("the spinner ends on a terminal of width 0", async () => {
  const command = `${process.execPath} --no-addons --import tsx ${join(ROOT, "src/index.ts")} publish -c hi -p linkedin`;
  const env = { ...process.env, HOME: home, CI: undefined, SOCIAL0_API_KEY: "sk_live_test", SOCIAL0_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  const child = spawn("script", ["-qec", command, "/dev/null"], { cwd: ROOT, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (d) => (out = (out + d).slice(-20_000)));
  const timer = setTimeout(() => child.kill("SIGKILL"), 12_000);
  const code = await new Promise((done) => child.on("exit", done));
  clearTimeout(timer);
  expect(code).toBe(0);
  expect(out).toContain("Post sent successfully");
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
});
