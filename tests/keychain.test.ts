import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const store = new Map<string, string>();

// Same shape Node gives `import("keytar")`: the whole API on `default`, and
// only some of the functions as named exports.
vi.mock("keytar", () => {
  const getPassword = async (s: string, a: string) => store.get(`${s}/${a}`) ?? null;
  return {
    getPassword,
    setPassword: undefined,
    deletePassword: undefined,
    default: {
      getPassword,
      setPassword: async (s: string, a: string, value: string) => void store.set(`${s}/${a}`, value),
      deletePassword: async (s: string, a: string) => store.delete(`${s}/${a}`),
    },
  };
});

let home: string;
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, KEY: process.env.SOCIAL0_API_KEY };

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "social0-keychain-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.SOCIAL0_API_KEY;
});

afterAll(() => {
  process.env.HOME = saved.HOME;
  if (saved.USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = saved.USERPROFILE;
  if (saved.KEY !== undefined) process.env.SOCIAL0_API_KEY = saved.KEY;
  rmSync(home, { recursive: true, force: true });
});

it("stores the key in the OS keychain and removes it on logout", async () => {
  const { storeApiKey, getCredentialStorage, getApiKey, deleteApiKey } = await import("../src/config/credentials.js");
  await storeApiKey("sk_live_fixture", { passphrase: "skip" });
  expect(await getCredentialStorage()).toBe("keychain");
  expect(await getApiKey()).toBe("sk_live_fixture");
  await deleteApiKey();
  expect(await getCredentialStorage()).toBe("none");
});
