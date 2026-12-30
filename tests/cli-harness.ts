/**
 * Runs the real CLI in a child process against a local stand-in for the API,
 * so flags, exit codes and what lands on stdout are checked as a user sees them.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

export const ROOT = resolve(__dirname, "..");
export const DRAFT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
export const JOB = "11111111-2222-4333-8444-555555555555";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Req = { method: string; path: string; query: Record<string, string>; body: any };

// Each test starts the CLI at least once.
vi.setConfig({ testTimeout: 30_000 });

export let server: Server;
export let home: string;
export let requests: Req[];
export let routes: Record<string, (req: Req) => Reply>;

export const account = (id: string, platform: string, day: number) => ({
  id,
  platform,
  username: id,
  is_active: true,
  token_status: "active",
  created_at: `2026-01-0${day}T00:00:00Z`,
});

export const job = (status: string, extra: object = {}) => ({
  tracking_id: JOB,
  post_id: DRAFT,
  status,
  total: 1,
  completed: status === "completed" ? 1 : 0,
  failed: status === "failed" ? 1 : 0,
  platform_statuses: [
    status === "completed"
      ? { platform: "linkedin", phase: "platform_success", message: "Published", error: null }
      : { platform: "linkedin", phase: "platform_failed", message: null, error: "Token revoked" },
  ],
  errors: [],
  failure_reason: status === "failed" ? "Token revoked" : null,
  ...extra,
});

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "social0-cli-"));
  requests = [];
  routes = {
    "GET /accounts": () => ({ body: { data: [account("li", "linkedin", 1), account("ig", "instagram", 2)] } }),
    "POST /posts": () => ({ status: 201, body: { id: DRAFT } }),
    "POST /posts/publish": () => ({ status: 202, body: { post_id: DRAFT, tracking_id: JOB, status: "queued" } }),
    [`POST /posts/${DRAFT}/publish`]: () => ({ status: 202, body: { tracking_id: JOB, status: "queued" } }),
    "POST /posts/schedule": (r) => ({ status: 201, body: { post_id: DRAFT, scheduled_at: r.body.scheduledAt } }),
    [`POST /posts/${DRAFT}/schedule`]: (r) => ({ body: { post_id: DRAFT, scheduled_at: r.body.scheduledAt } }),
    [`GET /jobs/${JOB}`]: () => ({ body: job("completed") }),
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      const raw = Buffer.concat(chunks).toString();
      const seen: Req = {
        method: req.method!,
        path: url.pathname.replace(/^\/v1/, ""),
        query: Object.fromEntries(url.searchParams),
        body: raw && req.method !== "PUT" ? JSON.parse(raw) : undefined,
      };
      requests.push(seen);
      const reply = routes[`${seen.method} ${seen.path}`]?.(seen) ?? {
        status: 404,
        body: { error: { code: "not_found", message: `No route ${seen.method} ${seen.path}` } },
      };
      res.writeHead(reply.status ?? 200, { "Content-Type": "application/json", ...reply.headers });
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
});

export function run(
  args: string[],
  opts: { env?: Record<string, string | undefined>; stdin?: string; keepStdinOpen?: boolean; timeoutMs?: number } = {},
): Promise<{ code: number | null; out: string; err: string }> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    NO_COLOR: "1",
    FORCE_COLOR: undefined,
    SOCIAL0_API_KEY: "sk_live_test",
    SOCIAL0_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    SOCIAL0_WORKSPACE_ID: undefined,
    SOCIAL0_MAX_RETRIES: undefined,
    ...opts.env,
  };
  return new Promise((done) => {
    // --no-addons keeps keytar from loading: these tests must never touch the real OS keychain.
    const child = spawn(process.execPath, ["--no-addons", "--import", "tsx", join(ROOT, "src/index.ts"), ...args], {
      cwd: ROOT,
      env: env as NodeJS.ProcessEnv,
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 8000);
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, err });
    });
    if (!opts.keepStdinOpen) child.stdin.end(opts.stdin ?? "");
  });
}

export const sent = (method: string, path: string) => requests.filter((r) => r.method === method && r.path === path);
export const file = (name: string, text: string) => {
  const path = join(home, name);
  writeFileSync(path, text);
  return path;
};
