/** What the CLI says and sends: errors, JSON, times, uploads, polling. */

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DRAFT, ROOT, account, file, home, requests, routes, run, sent, server } from "./cli-harness.js";

const MEDIA = "33333333-3333-4333-8333-333333333333";
const LI = "44444444-4444-4444-8444-44444444444a";

describe("lost answers and secrets", () => {
  it("a connection dropped mid-publish may have gone through", async () => {
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      if (req.url!.includes("/accounts")) res.end(JSON.stringify({ data: [account("li", "linkedin", 1)] }));
      else req.socket.destroy();
    });
    const r = await run(["publish", "-c", "x", "-p", "linkedin"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/may still have gone through/);
  });

  it("explains an answer that is not JSON", async () => {
    routes["GET /accounts"] = () => ({ body: "<!doctype html>" });
    const r = await run(["accounts"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not JSON");
    expect(r.err).not.toContain("Unexpected token");
  });

  it("never prints a key it cannot send", async () => {
    const r = await run(["accounts"], { env: { SOCIAL0_API_KEY: "sk_live_SECRET\nPART" } });
    expect(r.code).toBe(1);
    expect(r.out + r.err).not.toMatch(/SECRET|PART/);
    expect(r.err).toContain("SOCIAL0_API_KEY");
  });

  it("trims the key, and an empty SOCIAL0_API_URL means the default", async () => {
    const r = await run(["accounts"], { env: { SOCIAL0_API_KEY: " sk_live_test\n" } });
    expect(r.code).toBe(0);
    const url = await run(["whoami"], { env: { SOCIAL0_API_URL: "", SOCIAL0_API_KEY: "sk_live_a b" } });
    expect(url.err).not.toContain("Failed to parse URL");
  });
});

describe("post init", () => {
  it("prints a file `schedule` can read when redirected", async () => {
    const r = await run(["post", "init"]);
    await run(["schedule", file("post.json", r.out)]);
    expect(sent("POST", "/posts/schedule")[0]?.body.content).toBe("Your post content here");
  });
});

describe("--json on commands that change something", () => {
  it("prints the result as JSON", async () => {
    routes[`PATCH /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    routes[`DELETE /posts/${DRAFT}`] = () => ({ body: {} });
    routes["POST /inbox/comments/c1/reply"] = () => ({ body: { ok: true, reply_id: "r1" } });
    routes["POST /inbox/dms/d1/reply"] = () => ({ body: { ok: true, message_id: "m1" } });
    routes["POST /inbox/comments/c1/hide"] = () => ({ body: { ok: true } });
    for (const args of [
      ["post", "edit", DRAFT, "-c", "x"],
      ["post", "delete", DRAFT, "-y"],
      ["drafts", "delete", DRAFT, "-y"],
      ["inbox", "reply", "c1", "--publication", DRAFT, "-t", "hi"],
      ["inbox", "dm-reply", "d1", "-a", LI, "-t", "hi"],
      ["inbox", "hide", "c1", "--publication", DRAFT],
      ["import", file("p.json", JSON.stringify({ content: "x", platforms: ["linkedin"] }))],
    ]) {
      const r = await run([...args, "--json"]);
      expect(r.code, args.join(" ") + r.err).toBe(0);
      expect(() => JSON.parse(r.out), `${args.join(" ")} printed: ${r.out}`).not.toThrow();
    }
  });
});

describe("inbox", () => {
  it("shows the warning of a reply that was only partly sent", async () => {
    routes["POST /inbox/dms/d1/reply"] = () => ({ body: { ok: true, message_id: "m1", warning: "Attachment sent, but the text did not send." } });
    const r = await run(["inbox", "dm-reply", "d1", "-a", LI, "-t", "hi"]);
    expect(r.out + r.err).toContain("the text did not send");
  });

  it("says a DM thread has older messages, and pages to them", async () => {
    routes["GET /inbox/dms/d1"] = () => ({
      body: { conversation: { peer_name: "ann", platform: "bluesky", can_reply: true }, messages: [], has_more: true, next_cursor: "CUR" },
    });
    const r = await run(["inbox", "dm", "d1", "-a", LI]);
    expect(r.out).toContain("--cursor CUR");
    await run(["inbox", "dm", "d1", "-a", LI, "--cursor", "CUR"]);
    expect(sent("GET", "/inbox/dms/d1").at(-1)?.query.cursor).toBe("CUR");
  });
});

describe("days are counted in the timezone the post is scheduled in", () => {
  // 25 hours apart, so at any moment at least one is on another date than this machine.
  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("tomorrow 9am in %s", async (timezone) => {
    routes["GET /me"] = () => ({ body: { id: "u", timezone } });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
    const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    await run(["schedule", DRAFT, "-t", "tomorrow 9am"], { env: { TZ: "UTC" } });
    expect(sent("POST", `/posts/${DRAFT}/schedule`)[0]?.body.scheduledAt).toBe(`${tomorrow}T09:00:00+default`);
  });

  it("keeps a time that the machine's own clock change skips", async () => {
    await run(["schedule", DRAFT, "-t", "2027-03-28 01:30"], { env: { TZ: "Europe/London" } });
    expect(sent("POST", `/posts/${DRAFT}/schedule`)[0]?.body.scheduledAt).toBe("2027-03-28T01:30:00+default");
  });
});

describe("upload", () => {
  it("sends the type the file really has, and keeps the IDs of files already uploaded", async () => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    routes["POST /media/presign"] = (r) => ({ body: { upload_url: `${base}/put`, key: "k", storage_filename: r.body.filename } });
    routes["POST /media/confirm"] = () => ({ status: 201, body: { id: MEDIA, url: "u" } });
    routes["PUT /put"] = () => ({ body: {} });
    const webp = join(home, "photo.jpg");
    writeFileSync(webp, Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]));
    const text = file("notes.png", "not an image");
    const r = await run(["upload", webp, text]);
    expect(sent("POST", "/media/presign").map((q) => q.body.content_type)).toEqual(["image/webp"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain(MEDIA);
    expect(r.err).toContain("notes.png");
  });
});

describe("watch", () => {
  it("reports a rate limit and waits, instead of polling through it", async () => {
    routes["GET /posts"] = () => ({
      status: 429,
      headers: { "Retry-After": "1800" },
      body: { error: { code: "rate_limit_exceeded", message: "Too many requests." } },
    });
    const r = await run(["watch"], { timeoutMs: 6000 });
    expect(r.out + r.err).toMatch(/1800/);
    expect(requests.length).toBe(1);
  });
});

describe("install.sh", () => {
  it("runs under a POSIX sh, as the documented one-liner starts it", async () => {
    const { spawnSync } = await import("node:child_process");
    const bin = mkdtempSync(join(home, "bin-"));
    writeFileSync(join(bin, "npm"), '#!/bin/sh\necho "npm $*" >> "$LOG"\n', { mode: 0o755 });
    const log = join(home, "npm.log");
    const r = spawnSync("sh", [], {
      input: readFileSync(join(ROOT, "install.sh")),
      env: { PATH: `${bin}:${process.env.PATH}`, LOG: log },
      encoding: "utf8",
    });
    expect(r.stderr).not.toMatch(/Illegal option/);
    expect(r.status).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("install -g social0");
  });
});

it("needs no writable home folder when the key comes from the environment", async () => {
  const home = file("not-a-folder", "");
  const r = await run(["accounts", "--json"], { env: { HOME: home, USERPROFILE: home } });
  expect(r.err).toBe("");
  expect(JSON.parse(r.out)).toHaveLength(2);
});

it("--since is not ignored next to a preset --range", async () => {
  await run(["analytics", "--range", "28d", "--since", "2026-01-01", "--json"]);
  await run(["inbox", "--range", "28d", "--until", "2026-02-01", "--json"]);
  expect(requests.map((r) => r.query)).toContainEqual(expect.objectContaining({ range: "custom", since: "2026-01-01T00:00:00.000Z" }));
  expect(requests.map((r) => r.query)).toContainEqual(expect.objectContaining({ range: "custom", until: "2026-02-01T23:59:59.999Z" }));
});
