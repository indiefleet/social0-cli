import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ask = vi.hoisted(() => ({ input: vi.fn(), checkbox: vi.fn(async () => ["li"]) }));
vi.mock("@inquirer/prompts", () => ({ ...ask, confirm: vi.fn(), password: vi.fn(), select: vi.fn() }));

import { postCreateCommand } from "../src/commands/post.js";

const sent: string[] = [];
const isTTY = process.stdin.isTTY;

beforeEach(() => {
  sent.length = 0;
  process.stdin.isTTY = true;
  vi.stubEnv("SOCIAL0_API_KEY", "sk_live_test");
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (init?.method === "POST") sent.push(path);
    if (path.endsWith("/accounts"))
      return Response.json({ data: [{ id: "li", platform: "linkedin", username: "me", is_active: true, token_status: "active" }] });
    if (path.endsWith("/schedule")) return Response.json({ error: { code: "validation_error", message: "too soon" } }, { status: 400 });
    return Response.json(path.endsWith("/me") ? { timezone: "UTC" } : { id: "draft" });
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
});
afterEach(() => {
  process.stdin.isTTY = isTTY;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("cancelling at the schedule question creates nothing", async () => {
  ask.input.mockRejectedValueOnce(new Error("User force closed the prompt with SIGINT"));
  await expect(postCreateCommand({ content: "hi" })).rejects.toThrow("exit");
  expect(sent).toEqual([]);
});

it("a refused time leaves no draft behind", async () => {
  ask.input.mockResolvedValueOnce("tomorrow 9am");
  await expect(postCreateCommand({ content: "hi" })).rejects.toThrow("exit");
  expect(sent).toEqual(["/v1/posts/schedule"]);
});
