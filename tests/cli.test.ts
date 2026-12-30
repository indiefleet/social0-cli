/** The CLI run as a user runs it: flags, exit codes and stdout. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DRAFT, JOB, account, file, home, job, requests, routes, run, sent, server } from "./cli-harness.js";

describe("publish flags are honoured when a target is given", () => {
  it("schedules a draft with --schedule instead of publishing it now", async () => {
    const r = await run(["publish", DRAFT, "--schedule", "2099-01-02 09:00"]);
    expect(sent("POST", `/posts/${DRAFT}/publish`)).toHaveLength(0);
    expect(sent("POST", `/posts/${DRAFT}/schedule`)[0]?.body.scheduledAt).toBe("2099-01-02T09:00:00+default");
    expect(r.code).toBe(0);
  });

  it("schedules a markdown file with --schedule and uses --platform and --media", async () => {
    const md = file("launch.md", "---\nplatforms:\n  - linkedin\n---\n\nLaunch");
    await run(["publish", md, "-p", "instagram", "-m", "m1", "-s", "2099-01-02 09:00"]);
    expect(sent("POST", "/posts/publish")).toHaveLength(0);
    expect(sent("POST", "/posts/schedule")[0]?.body).toMatchObject({ platforms: ["ig"], media: ["m1"] });
  });

  it("refuses --platform on a saved post rather than posting to its other accounts", async () => {
    const r = await run(["publish", DRAFT, "--platform", "linkedin"]);
    expect(sent("POST", `/posts/${DRAFT}/publish`)).toHaveLength(0);
    expect(r.code).toBe(1);
    expect(r.err).toContain("--platform");
  });

  it("refuses post create with both --publish and --schedule", async () => {
    const r = await run(["post", "create", "-c", "x", "-p", "linkedin", "--publish", "-s", "2099-01-02 09:00"]);
    expect(sent("POST", "/posts/publish")).toHaveLength(0);
    expect(r.code).toBe(1);
  });
});

describe("publish outcome", () => {
  it("reports a failed job as failed, with the reason and exit code 1", async () => {
    routes[`GET /jobs/${JOB}`] = () => ({ body: job("failed") });
    for (const args of [
      ["publish", "-c", "x", "-p", "linkedin"],
      ["drafts", "publish", DRAFT],
      ["post", "create", "-c", "x", "-p", "linkedin", "--publish"],
    ]) {
      const r = await run(args);
      expect(r.out + r.err).toContain("Token revoked");
      expect(r.out + r.err).not.toMatch(/successfully|Draft published/);
      expect(r.code).toBe(1);
    }
  });

  it("says a partial job was partial and how to retry only the failed accounts", async () => {
    routes[`GET /jobs/${JOB}`] = () => ({ body: job("partial") });
    const r = await run(["publish", "-c", "x", "-p", "linkedin"]);
    expect(r.err).not.toContain("successfully");
    // POST /v1/posts/{id}/publish on a partial post sends to the failed accounts only.
    expect(r.err).toContain(`social0 publish ${DRAFT}`);
  });

  it("shows the API warning when some accounts could not be queued", async () => {
    routes["POST /posts/publish"] = () => ({
      status: 202,
      body: { post_id: DRAFT, tracking_id: JOB, status: "queued", warning: "instagram could not be queued" },
    });
    const r = await run(["publish", "-c", "x", "-p", "linkedin", "instagram", "--json"]);
    expect(r.err).toContain("instagram could not be queued");
    expect(r.err).not.toContain("successfully");
    expect(JSON.parse(r.out).tracking_id).toBe(JOB);
  });

  it("gives the tracking ID and warns against a second publish when status checks fail", async () => {
    routes[`GET /jobs/${JOB}`] = () => ({ status: 500, body: { error: { code: "internal_error", message: "boom" } } });
    const r = await run(["publish", "-c", "x", "-p", "linkedin"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`social0 status ${JOB}`);
    expect(r.err).toMatch(/do not publish .*again/i);
  });

  it("says a timed out publish may have gone through", async () => {
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      if (req.url!.includes("/accounts")) res.end(JSON.stringify({ data: [account("li", "linkedin", 1)] }));
    });
    const r = await run(["publish", "-c", "x", "-p", "linkedin"], { env: { SOCIAL0_REQUEST_TIMEOUT_MS: "700" } });
    expect(r.err).toMatch(/may still have gone through/);
  });
});

describe("rate limits", () => {
  it("reports a long Retry-After instead of sleeping on it", async () => {
    routes["POST /posts/publish"] = () => ({
      status: 429,
      headers: { "Retry-After": "3000" },
      body: { error: { code: "rate_limit_exceeded", message: "Too many requests." } },
    });
    const r = await run(["publish", "-c", "x", "-p", "linkedin"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Retry after 3000s");
  });
});

describe("batch files", () => {
  it("schedules nothing when a later item is invalid", async () => {
    const batch = file(
      "posts.json",
      JSON.stringify([
        { content: "one", platforms: ["linkedin"], schedule: "2099-01-02 09:00" },
        { content: "two", platforms: ["linkedin"], schedule: "not a time" },
      ]),
    );
    for (const command of ["schedule", "import"]) {
      const r = await run([command, batch]);
      expect(r.code).toBe(1);
      expect(sent("POST", "/posts/schedule")).toHaveLength(0);
    }
  });

  it("says how many items already went through when the API fails midway", async () => {
    let n = 0;
    routes["POST /posts/schedule"] = () =>
      ++n === 1
        ? { status: 201, body: { post_id: DRAFT, scheduled_at: "x" } }
        : { status: 400, body: { error: { code: "validation_error", message: "Free post limit reached." } } };
    const item = { content: "one", platforms: ["linkedin"], schedule: "2099-01-02 09:00" };
    const r = await run(["schedule", file("posts.json", JSON.stringify([item, item, item]))]);
    expect(r.err).toContain("Free post limit reached.");
    expect(r.err).toContain("1 of 3");
  });
});

describe("--json", () => {
  it("prints only JSON on stdout", async () => {
    for (const args of [
      ["post", "create", "-c", "x", "-p", "linkedin", "--json"],
      ["post", "create", "-c", "x", "-p", "linkedin", "-s", "2099-01-02 09:00", "--json"],
      ["publish", "-c", "x", "-p", "linkedin", "-s", "2099-01-02 09:00", "--json"],
      ["schedule", "-c", "x", "-p", "linkedin", "-t", "2099-01-02 09:00", "--json"],
      ["schedule", DRAFT, "-t", "2099-01-02 09:00", "--json"],
      ["drafts", "schedule", DRAFT, "-t", "2099-01-02 09:00", "--json"],
    ]) {
      const r = await run(args);
      expect(() => JSON.parse(r.out), `${args.join(" ")} printed: ${r.out}`).not.toThrow();
    }
  });

  it("prints an empty list when there are no accounts", async () => {
    routes["GET /accounts"] = () => ({ body: { data: [] } });
    expect(JSON.parse((await run(["accounts", "--json"])).out)).toEqual([]);
  });
});

describe("login", () => {
  const stored = () => readFileSync(join(home, ".social0", "credentials"), "utf8");
  const env = { SOCIAL0_API_KEY: undefined };

  it("keeps the working key when the new one is rejected", async () => {
    routes["GET /me"] = () => ({ body: { id: "u1" } });
    await run(["login", "--skip-passphrase"], { env, stdin: "sk_live_good" });
    const saved = stored();
    const reject = () => ({ status: 401, body: { error: { code: "invalid_api_key", message: "Invalid API key" } } });
    routes["GET /me"] = reject;
    routes["GET /accounts"] = reject;
    const r = await run(["login", "--skip-passphrase"], { env, stdin: "sk_live_bad" });
    expect(r.code).toBe(1);
    expect(stored()).toBe(saved);
  });
});

describe("windows", () => {
  it("treats --since / --until as a custom range", async () => {
    for (const [command, path] of [["analytics", "/analytics/overview"], ["inbox", "/inbox/comments"]] as const) {
      await run([command, "--since", "2026-01-01", "--until", "2026-02-01"]);
      expect(sent("GET", path)[0]?.query).toMatchObject({ range: "custom", since: "2026-01-01T00:00:00.000Z", until: "2026-02-01T23:59:59.999Z" });
    }
  });
});

describe("errors", () => {
  it("prints an API error without a stack trace on every command", async () => {
    const r = await run(["export"], { env: { SOCIAL0_API_KEY: undefined } });
    expect(r.code).toBe(1);
    expect(r.err).toContain("Not authenticated");
    expect(r.err).not.toMatch(/\n\s+at /);
  });

  it("stops watch and logs when the key is missing", async () => {
    for (const command of ["watch", "logs"]) {
      const r = await run([command], { env: { SOCIAL0_API_KEY: undefined }, timeoutMs: 4000 });
      expect(r.code).toBe(1);
      expect(r.err).toContain("Not authenticated");
    }
  });

  it("shows which field the API rejected", async () => {
    routes["POST /posts"] = () => ({
      status: 400,
      body: { error: { code: "validation_error", message: "Invalid request body.", details: { issues: ["content: too long"] } } },
    });
    const r = await run(["post", "create", "-c", "x", "-p", "linkedin"]);
    expect(r.err).toContain("content: too long");
  });

  it("does not dump a gateway HTML page", async () => {
    routes["GET /accounts"] = () => ({ status: 502, body: "<!DOCTYPE html><html><body>Bad gateway</body></html>" });
    const r = await run(["accounts"]);
    expect(r.err).toContain("HTTP 502");
    expect(r.err).not.toContain("<html>");
  });

  it("explains an unknown account on disconnect", async () => {
    const r = await run(["accounts", "disconnect", "facebook", "-y"]);
    expect(r.err).toContain("No matching accounts for: facebook");
  });

  it("rejects an output format it cannot print", async () => {
    const r = await run(["config", "set", "outputFormat", "xml"]);
    expect(r.code).toBe(1);
  });
});

describe("export", () => {
  it("writes every page, not only the first 100 posts", async () => {
    routes["GET /posts"] = (r) => ({
      body: {
        data: [{ id: `p${r.query.page ?? 1}`, content: "x" }],
        pagination: { page: Number(r.query.page ?? 1), limit: 100, total: 3, total_pages: 3 },
      },
    });
    const r = await run(["export"]);
    expect(JSON.parse(r.out).map((p: { id: string }) => p.id)).toEqual(["p1", "p2", "p3"]);
  });
});
