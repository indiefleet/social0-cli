/** Files, IDs and account names the CLI is given. */

import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { DRAFT, JOB, account, file, home, requests, routes, run, sent } from "./cli-harness.js";

const MEDIA = "33333333-3333-4333-8333-333333333333";
const LI = "44444444-4444-4444-8444-44444444444a";

describe("markdown files", () => {
  const publishFile = async (text: string, ...args: string[]) => {
    const r = await run(["publish", file("post.md", text), ...args]);
    return { ...r, body: sent("POST", "/posts/publish")[0]?.body };
  };

  it("attaches the media listed in the front matter", async () => {
    const { body } = await publishFile(`---\nplatforms:\n  - linkedin\nmedia:\n  - ${MEDIA}\n---\nHi`);
    expect(body).toMatchObject({ content: "Hi", media: [MEDIA] });
  });

  it("reads inline lists, quotes and comments", async () => {
    const { body } = await publishFile(`---\nplatforms: ["linkedin", 'instagram'] # both\nmedia: [${MEDIA}]\n---\nHi`);
    expect(body).toMatchObject({ content: "Hi", platforms: ["li", "ig"], media: [MEDIA] });
  });

  it("does not publish the front matter itself when the file starts with a byte order mark", async () => {
    const { body } = await publishFile("\ufeff---\r\nplatforms:\r\n  - linkedin\r\n---\r\nHi\r\n");
    expect(body).toMatchObject({ content: "Hi", platforms: ["li"] });
  });

  it("publishes every file a quoted pattern matches, and none when one is broken", async () => {
    file("a1.md", "---\nplatforms:\n  - linkedin\n---\nOne");
    file("a2.md", "---\nplatforms:\n  - nowhere\n---\nTwo");
    const broken = await run(["publish", join(home, "a*.md")]);
    expect(broken.code).toBe(1);
    expect(sent("POST", "/posts/publish")).toHaveLength(0);

    file("a2.md", "---\nplatforms:\n  - instagram\n---\nTwo");
    const r = await run(["publish", join(home, "a*.md")]);
    expect(r.code).toBe(0);
    expect(sent("POST", "/posts/publish").map((p) => p.body.content)).toEqual(["One", "Two"]);
  });

  it("fails when a pattern matches nothing", async () => {
    const r = await run(["publish", join(home, "none*.md")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("No files match");
  });

  it("points a JSON file to schedule or import instead of asking for content", async () => {
    const r = await run(["publish", file("posts.json", "[]"), "-p", "linkedin"], { stdin: "stray input" });
    expect(sent("POST", "/posts/publish")).toHaveLength(0);
    expect(r.err).toContain("social0 schedule");
  });
});

describe("JSON files keep everything they list", () => {
  const item = { content: "x", platforms: ["linkedin"], schedule: "2099-01-02T09:00:00Z" };

  it("schedule sends media, metadata and platform options", async () => {
    const extra = { media: [MEDIA], metadata: { a: 1 }, platform_options: { linkedin: { content: "y" } } };
    await run(["schedule", file("p.json", JSON.stringify({ ...item, ...extra }))]);
    expect(sent("POST", "/posts/schedule")[0]?.body).toMatchObject(extra);
  });

  it("import sends media, under the name export writes too", async () => {
    await run(["import", file("p.json", JSON.stringify([{ ...item, media_ids: [MEDIA] }, { content: "d", platforms: ["linkedin"], media: [MEDIA] }]))]);
    expect(sent("POST", "/posts/schedule")[0]?.body.media).toEqual([MEDIA]);
    expect(sent("POST", "/posts")[0]?.body.media).toEqual([MEDIA]);
  });

  it("import names the item without platforms before sending any", async () => {
    const r = await run(["import", file("p.json", JSON.stringify([item, { content: "no target" }]))]);
    expect(requests.filter((q) => q.method === "POST")).toHaveLength(0);
    expect(r.err).toMatch(/[Ii]tem 2.*platforms/);
  });
});

describe("post references", () => {
  it("does not take a list number for a post ID", async () => {
    const other = `1${DRAFT.slice(1)}`;
    routes["GET /posts"] = () => ({ body: { data: [{ id: other, content: "x" }], pagination: { total: 1, total_pages: 1 } } });
    routes[`DELETE /posts/${other}`] = () => ({ status: 200 });
    routes[`POST /posts/${other}/publish`] = () => ({ status: 202, body: { tracking_id: JOB } });
    for (const args of [["drafts", "publish", "1"], ["drafts", "delete", "1", "-y"], ["publish", "1"]]) {
      const r = await run(args);
      expect(r.code).toBe(1);
      expect(requests.filter((q) => q.method !== "GET")).toHaveLength(0);
    }
  });
});

describe("account references", () => {
  beforeEach(() => {
    routes["GET /accounts"] = () => ({ body: { data: [account(LI, "linkedin", 1), account("ma", "mastodon", 2)] } });
  });

  it("accepts an account UUID", async () => {
    await run(["publish", "-c", "x", "-p", LI.toUpperCase()]);
    expect(sent("POST", "/posts/publish")[0]?.body.platforms).toEqual([LI]);
  });

  it("takes the same platform names everywhere", async () => {
    routes["POST /accounts/connect"] = () => ({ body: { authorization_url: "https://x" } });
    await run(["accounts", "connect", "ig"]);
    await run(["inbox", "--platform", "x"]);
    expect(sent("POST", "/accounts/connect")[0]?.body.platform).toBe("instagram");
    expect(sent("GET", "/inbox/comments")[0]?.query.platform).toBe("twitter_x");
  });
});

describe("without a terminal", () => {
  it("names the missing flag instead of waiting on a prompt", async () => {
    for (const [args, flag] of [
      [["publish", "-c", "x"], "--platform"],
      [["schedule", "-t", "2099-01-02 09:00", "-p", "linkedin"], "--content"],
      [["post", "delete", DRAFT], "--yes"],
    ] as const) {
      const r = await run([...args], { keepStdinOpen: true, timeoutMs: 15_000 });
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err).toContain(flag);
    }
    expect(requests.filter((q) => q.method !== "GET")).toHaveLength(0);
  });
});
