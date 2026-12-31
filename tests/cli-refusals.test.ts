/** Input that used to be dropped, or failures that looked like success. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi, afterEach } from "vitest";
import { parseNaturalTime } from "../src/utils/dates.js";
import { decodeText, parseMarkdownFrontMatter } from "../src/utils/files.js";
import { DRAFT, JOB, ROOT, account, file, job, requests, routes, run, sent } from "./cli-harness.js";

const writes = () => requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.path}`);

describe("nothing goes out when the command contradicts itself", () => {
  it.each([
    [["drafts", "publish", DRAFT, "--time", "tomorrow 9am"], /drafts schedule/],
    [["publish", "-c", "x", "-p", "linkedin", "--schedule", ""], /--schedule is empty/],
    [["post", "edit", DRAFT, "--content", "", "-t", "tomorrow 9am"], /--content is empty/],
    [["publish", DRAFT, "--content", ""], /--content is empty/],
    [["publish", "-c", "x", "-p", "linkedin", "--workspace", ""], /--workspace is empty/],
    [["schedule", DRAFT, "-t", "tomorrow 9am", "-c", "new text"], /do not apply/],
    [["schedule", DRAFT, "-t", "tomorrow 9am", "-p", "instagram"], /do not apply/],
    [["schedule", "p.json", "-t", "tomorrow 9am"], /its own times/],
    [["post", "edit", DRAFT, "-c", "new", "-t", "12/01/2027"], /Ambiguous/],
  ])("%j", async (args, message) => {
    routes[`GET /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    const r = await run(args);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(message);
    expect(writes()).toEqual([]);
  });

  it("waits for no one on the menu without a terminal", async () => {
    const r = await run([], { keepStdinOpen: true });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no terminal/);
  });
});

describe("front matter", () => {
  const parse = (yaml: string) => parseMarkdownFrontMatter(`---\n${yaml}\n---\nHi`);

  it("keeps every entry around comments and blank lines", () => {
    expect(parse("platforms:\n  - linkedin\n  # - tiktok\n  - twitter\nmedia:\n  - m1\n\n  - m2")).toEqual({
      content: "Hi",
      platforms: ["linkedin", "twitter"],
      media: ["m1", "m2"],
    });
  });

  it("reads the schedule however it is written, and refuses an empty one", () => {
    expect(parse("Schedule: tomorrow 9am").schedule).toBe("tomorrow 9am");
    expect(parse("schedule:\n  tomorrow 9am").schedule).toBe("tomorrow 9am");
    expect(parse("schedule: 2027-01-02 09:00").schedule).toBe("2027-01-02 09:00");
    expect(() => parse("schedule:")).toThrow(/empty/);
    expect(() => parse("title: a: b")).toThrow(/not valid YAML/);
  });

  it("reads the names the API and export use", () => {
    expect(parse("platform: linkedin\nmedia_ids: [m1]\nscheduled_at: 2027-03-01 09:00\nplatform_options:\n  x: {madeWithAi: true}")).toEqual({
      content: "Hi",
      platforms: ["linkedin"],
      media: ["m1"],
      schedule: "2027-03-01 09:00",
      platform_options: { x: { madeWithAi: true } },
    });
    expect(() => parse("scheduled_at:")).toThrow(/`scheduled_at:` in the front matter is empty/);
    for (const name of ["time", "scheduled", "publish_at", "schedule at", "when"]) expect(() => parse(`${name}: tomorrow`), name).toThrow(/schedule:/);
    expect(() => parse("schedule: tomorrow 9am\ntz: Asia/Tokyo")).toThrow(/timezone:/);
    for (const mark of ["draft: true", "status: draft"]) expect(() => parse(mark)).toThrow(/is a draft/);
    expect(parse("draft: false").content).toBe("Hi");
    expect(parse("title: x\ndate: 2020-01-01").content).toBe("Hi");
  });

  it("is found after a blank line", () => {
    expect(parseMarkdownFrontMatter("\ufeff\n---\nschedule: tomorrow 9am\n---\nHi")).toEqual({ content: "Hi", schedule: "tomorrow 9am" });
  });

  it("publishes text between two rules as text", () => {
    expect(parseMarkdownFrontMatter("---\nJust a thought\n---\nHi").content).toBe("---\nJust a thought\n---\nHi");
    for (const text of ["---\n# Big news\n---\nWe shipped.", "---\n- one\n- two\n---\nWorld"]) expect(parseMarkdownFrontMatter(text)).toEqual({ content: text });
    expect(parseMarkdownFrontMatter("---\n\n---\nHi")).toEqual({ content: "Hi" });
  });
});

describe("times", () => {
  afterEach(() => vi.useRealTimers());

  it("refuses dotted and dashed dates, which could be either day or month first", () => {
    for (const t of ["10.01.2099 09:00", "5-1-2099 9am"]) expect(() => parseNaturalTime(t)).toThrow(/Ambiguous/);
    expect(parseNaturalTime("2099-08-10 14:00")).toBe("2099-08-10T14:00:00+default");
  });

  it("counts days in the timezone written after the time", () => {
    vi.useFakeTimers();
    vi.setSystemTime("2026-12-31T02:00:00Z"); // 18:00 on Dec 30 in PST
    expect(parseNaturalTime("tomorrow 9am PST")).toBe("2026-12-31T17:00:00.000Z");
    expect(parseNaturalTime("today 8pm PST")).toBe("2026-12-31T04:00:00.000Z");
    expect(parseNaturalTime("in 2 hours")).toBe("2026-12-31T04:00:00.000Z");
  });
});

describe("failures", () => {
  it("a failing gateway says the post may exist; a refusal does not", async () => {
    const publish = () => run(["publish", "-c", "x", "-p", "linkedin"]);
    routes["POST /posts/publish"] = () => ({ status: 504, body: undefined });
    expect((await publish()).err).toMatch(/may still have gone through/);
    routes["POST /posts/publish"] = () => ({ status: 503, body: { error: { code: "unavailable", message: "Try later" } } });
    expect((await publish()).err).not.toMatch(/may still/);
    routes["POST /posts/publish"] = () => ({ status: 400, body: { error: { code: "validation_error", message: "No" } } });
    expect((await publish()).err).not.toMatch(/may still/);
  });

  it("after an unclear reply, points to the thread and not to the posts", async () => {
    const lost = () => ({ status: 502, body: undefined });
    routes["POST /inbox/dms/conv1/reply"] = lost;
    routes["POST /inbox/comments/c1/reply"] = lost;
    const LI = "44444444-4444-4444-8444-44444444444a";
    expect((await run(["inbox", "dm-reply", "conv1", "--account", LI, "--text", "x"])).err).toContain("social0 inbox dm conv1");
    expect((await run(["inbox", "reply", "c1", "--publication", DRAFT, "--text", "x"])).err).toContain("social0 inbox comments");
  });

  it("login does not print a key with a line break in it", async () => {
    const r = await run(["login", "--skip-passphrase"], { stdin: "sk_live_SECRETA\nsk_live_SECRETB\n", env: { SOCIAL0_API_KEY: undefined } });
    expect(r.code).toBe(1);
    expect(r.out + r.err).not.toMatch(/SECRET/);
    expect(r.err).toMatch(/line break/);
  });

  it("exit with 1", async () => {
    routes[`GET /jobs/${JOB}`] = () => ({ body: job("failed") });
    routes["POST /posts/bulk-delete"] = () => ({ body: { deleted: [], failed: [{ id: DRAFT, error: "live" }] } });
    routes[`GET /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    routes["POST /webhooks/w1/test"] = () => ({ body: { status: "failed", response_status: 500, error: "x" } });
    routes["GET /accounts"] = () => ({ status: 401, body: { error: { code: "invalid_api_key", message: "No" } } });
    for (const args of [["status", JOB], ["status", JOB, "--json"], ["post", "bulk-delete", DRAFT, "-y"], ["webhooks", "test", "w1"], ["doctor", "--json"]])
      expect((await run(args)).code, args.join(" ")).toBe(1);
  });
});

describe("--json is one JSON document", () => {
  it("for several files, an authorization link and accounts with their IDs", async () => {
    const a = file("ja.md", "---\nplatforms: linkedin\n---\nA");
    file("jb.md", "---\nplatforms: linkedin\nschedule: tomorrow 9am\n---\nB");
    const both = await run(["publish", a.replace("ja.md", "j*.md"), "--json"]);
    expect(JSON.parse(both.out)).toHaveLength(2);
    expect(sent("POST", "/posts/publish")).toHaveLength(1);

    routes["POST /accounts/connect"] = () => ({ body: { authorization_url: "https://x" } });
    expect(JSON.parse((await run(["accounts", "connect", "linkedin", "--json"])).out).authorization_url).toBe("https://x");
    expect(JSON.parse((await run(["accounts", "--json"])).out)[0].ACCOUNT_ID).toBe("li");
  });
});

describe("analytics", () => {
  it("refuses a range the API would replace with the last 7 days", async () => {
    for (const range of [["--since", "last monday"], ["--since", "2026-12-08", "--until", "2026-12-07"], ["--since", "2999-01-01"]])
      expect((await run(["analytics", ...range])).code, range.join(" ")).toBe(1);
    expect(requests).toEqual([]);
  });

  it("says which publications are missing from the totals", async () => {
    const failed = { platform: "twitter_x", status: "error", error: "X rate limit reached", metrics: {} };
    routes["GET /analytics/overview"] = () => ({
      body: { range: "7d", since: "2026-12-24", until: "2026-12-30", totals: {}, publications: [failed, failed], by_platform: [], top_posts: [], accounts_needing_reconnect: [], partial: false, sampled: false },
    });
    expect((await run(["analytics"])).out).toMatch(/2 publication\(s\) not counted, twitter: X rate limit reached/);
  });
});

describe("piped text and account names", () => {
  it("schedule and post edit read the text from stdin, like publish", async () => {
    await run(["schedule", "-t", "tomorrow 9am", "-p", "linkedin"], { stdin: "hello\n" });
    expect(sent("POST", "/posts/schedule")[0]?.body).toMatchObject({ content: "hello", platforms: ["li"] });
    routes[`GET /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    routes[`PATCH /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    await run(["post", "edit", DRAFT], { stdin: "new text\n" });
    expect(sent("PATCH", `/posts/${DRAFT}`)[0]?.body).toEqual({ content: "new text" });
  });

  it("accounts disconnect takes a platform name, not only a number that shifts", async () => {
    routes["DELETE /accounts/ig"] = () => ({ status: 204 });
    expect((await run(["accounts", "disconnect", "instagram", "--yes"])).code).toBe(0);
    expect(sent("DELETE", "/accounts/ig")).toHaveLength(1);
    expect((await run(["accounts", "disconnect", "9", "--yes"])).code).toBe(1);
  });
});

describe("next steps and accounts by name", () => {
  it("disconnect by name never picks one of several accounts, and says which one it removes", async () => {
    const dead = { ...account("old", "linkedin", 1), is_active: false, token_status: "expired" };
    routes["GET /accounts"] = () => ({ body: { data: [dead, account("li", "linkedin", 2), account("ig", "instagram", 3)] } });
    routes["DELETE /accounts/ig"] = () => ({ status: 204 });
    const r = await run(["accounts", "disconnect", "linkedin", "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/1 \(old\), 2 \(li\)/);
    expect(writes()).toEqual([]);
    expect((await run(["accounts", "disconnect", "ig", "--yes"])).out).toContain("@ig");
  });

  it("commands to run next stay in the workspace of --workspace", async () => {
    const WS = "77777777-7777-4777-8777-777777777777";
    routes["POST /posts/publish"] = () => ({ status: 504 });
    const args = ["publish", "-c", "x", "-p", "linkedin"];
    expect((await run([...args, "--workspace", WS])).err).toContain(`social0 post list --workspace ${WS}`);
    expect((await run(args)).err).toContain("`social0 post list`");
    expect((await run(["post", "create", "-c", "x", "-p", "linkedin", "--workspace", WS])).out).toContain(`--workspace ${WS}`);
  });

  it("a feature a server does not have did not maybe run", async () => {
    routes[`GET /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
    routes[`PUT /posts/${DRAFT}/auto-repost`] = () => ({ status: 501, body: { error: { code: "not_available", message: "Hosted only." } } });
    expect((await run(["post", "auto-repost", DRAFT, "--interval", "24"])).err).not.toMatch(/may still/);
  });

  it("logs watches more than the ten newest posts", async () => {
    const posts = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, status: "scheduled", content: `post ${i}`, updated_at: "2026-01-01T00:00:00Z" }));
    routes["GET /posts"] = (r) => ({ body: { data: posts.slice(0, Number(r.query.limit)), pagination: { page: 1, total: 30, total_pages: 1 } } });
    await run(["logs"], { timeoutMs: 3000 });
    expect(requests[0]?.query.limit).toBe("100");
  });
});

it("JSON files take the API's names too", async () => {
  const item = { content: "x", platforms: ["linkedin"], scheduledAt: "2099-03-01T09:00:00Z", media_ids: ["m1"] };
  await run(["import", file("i.json", JSON.stringify(item))]);
  await run(["schedule", file("s.json", JSON.stringify([item]))]);
  const bodies = sent("POST", "/posts/schedule").map((r) => r.body);
  expect(bodies).toHaveLength(2);
  for (const body of bodies) expect(body).toMatchObject({ scheduledAt: "2099-03-01T09:00:00Z", media: ["m1"] });
});

it("a file's own timezone is used, not dropped", async () => {
  const item = { content: "x", platforms: ["linkedin"], scheduled_at: "2099-03-10T09:00:00", timezone: "America/New_York" };
  await run(["import", file("i.json", JSON.stringify(item))]);
  await run(["schedule", file("s.json", JSON.stringify([item]))]);
  await run(["publish", file("p.md", "---\nplatforms: linkedin\nschedule: 2099-03-10 09:00\ntimezone: America/New_York\n---\nx")]);
  const bodies = sent("POST", "/posts/schedule").map((r) => r.body);
  expect(bodies).toHaveLength(3);
  for (const body of bodies) expect(body).toMatchObject({ scheduledAt: "2099-03-10T09:00:00", timezone: "America/New_York" });
});

it("webhooks delete does not claim to delete one that is not there", async () => {
  routes["DELETE /webhooks/nope"] = () => ({ status: 204 });
  routes["GET /webhooks/nope"] = () => ({ status: 404, body: { error: { code: "not_found", message: "Webhook not found" } } });
  expect((await run(["webhooks", "delete", "nope", "--yes"])).code).toBe(1);
  expect(writes()).toEqual([]);
});

it("installs where the keychain module cannot be built: it is optional", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  expect(pkg.dependencies.keytar).toBeUndefined();
  expect(pkg.optionalDependencies.keytar).toBeDefined();
});

describe("text that is not plain UTF-8", () => {
  it("reads UTF-16 as PowerShell writes it, and refuses what it can't read", async () => {
    const text = "---\nplatforms: linkedin\nschedule: 2099-03-10 09:00\n---\nCafé";
    const path = file("ps.md", "");
    writeFileSync(path, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
    await run(["publish", path]);
    expect(sent("POST", "/posts/schedule")[0]?.body).toMatchObject({ content: "Café" });
    writeFileSync(path, Buffer.from("Caf\xe9", "latin1"));
    const r = await run(["publish", path, "-p", "linkedin"]);
    expect(r.err).toMatch(/not UTF-8/);
    expect(writes()).toHaveLength(1);
    expect(decodeText(Buffer.from("\ufeff[1]"), "x")).toBe("[1]");
  });

  it("front matter in piped text is refused, not published", async () => {
    for (const args of [["publish", "-p", "linkedin"], ["post", "create", "-p", "linkedin"]]) {
      const r = await run(args, { stdin: "---\nschedule: 2099-03-10 09:00\n---\nHi" });
      expect(r.err).toMatch(/social0 publish <file.md>/);
    }
    expect(writes()).toEqual([]);
    // Windows line endings are not front matter.
    expect((await run(["publish", "-p", "linkedin"], { stdin: "Line one\r\nLine two\r\n" })).code).toBe(0);
  });
});

it("import keeps an exported draft a draft, whatever time it was planned for", async () => {
  const item = { content: "x", platforms: ["linkedin"], status: "draft", scheduled_at: "2099-03-01T09:00:00Z" };
  await run(["import", file("d.json", JSON.stringify(item))]);
  expect(writes()).toEqual(["POST /posts"]);
  await run(["import", file("d.json", JSON.stringify({ ...item, schedule: "2099-03-01 09:00" }))]);
  expect(writes()).toEqual(["POST /posts", "POST /posts/schedule"]);
});

it("post edit names the accounts that keep their own text", async () => {
  routes[`GET /posts/${DRAFT}`] = () => ({ body: { id: DRAFT } });
  const platforms = [{ connected_account_id: "x1", platform: "twitter_x" }, { connected_account_id: "li", platform: "linkedin" }];
  routes[`PATCH /posts/${DRAFT}`] = () => ({ body: { id: DRAFT, platforms, metadata: { accountCaptions: { x1: "at 7pm" } } } });
  expect((await run(["post", "edit", DRAFT, "-c", "at 8pm"])).err).toMatch(/Not every account gets this text: twitter publishes its own/);
  expect((await run(["post", "edit", DRAFT, "-c", "at 7pm"])).err).not.toMatch(/Not every/);
});
