import { isUuid } from "./uuid.js";
import type { ConnectedAccount, AccountAlias } from "../types/index.js";

let cachedAccounts: ConnectedAccount[] = [];

export function setAccountCache(accounts: ConnectedAccount[]): void {
  cachedAccounts = accounts;
}

export function getAccountCache(): ConnectedAccount[] {
  return cachedAccounts;
}

export function buildAliases(accounts: ConnectedAccount[]): AccountAlias[] {
  // Stable ordering so numeric IDs don't reshuffle between runs
  const sorted = [...accounts].sort((a, b) => {
    const ac = a.created_at ?? "";
    const bc = b.created_at ?? "";
    if (ac !== bc) return ac < bc ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  return sorted.map((account, i) => ({ alias: i + 1, account }));
}

const PLATFORM_ALIASES: Record<string, string> = {
  twitter: "twitter_x",
  x: "twitter_x",
  ig: "instagram",
  fb: "facebook",
  yt: "youtube",
  li: "linkedin",
  bsky: "bluesky",
  pin: "pinterest",
  masto: "mastodon",
};

/** The API's name for a platform as people type it. */
export function normalizePlatformName(platform: string): string {
  const name = platform.trim().toLowerCase();
  return PLATFORM_ALIASES[name] ?? name;
}

export function formatPlatformName(platform: string): string {
  if (platform === "twitter_x") return "twitter";
  return platform.replace(/_/g, " ");
}

export function formatAccountLabel(alias: AccountAlias): string {
  const platform = formatPlatformName(alias.account.platform);
  const name = alias.account.username ?? "Unknown";
  const status =
    alias.account.token_status === "expired"
      ? " (expired)"
      : !alias.account.is_active
        ? " (inactive)"
        : "";
  return `${alias.alias}. ${platform} (${name})${status}`;
}

export function resolveAliasToId(alias: number, accounts?: ConnectedAccount[]): string | null {
  const list = accounts ?? cachedAccounts;
  const index = alias - 1;
  return list[index]?.id ?? null;
}

export function resolveAliasesToIds(aliases: number[], accounts?: ConnectedAccount[]): string[] {
  const list = accounts ?? cachedAccounts;
  return aliases
    .map((a) => resolveAliasToId(a, list))
    .filter((id): id is string => id !== null);
}

export function resolvePlatformToIds(
  platforms: string[],
  accounts?: ConnectedAccount[],
): string[] {
  const list = accounts ?? cachedAccounts;
  const ids: string[] = [];
  for (const platform of platforms) {
    const normalized = normalizePlatformName(platform);
    const matches = list.filter(
      (a) =>
        a.platform === normalized ||
        formatPlatformName(a.platform) === platform.toLowerCase(),
    );
    const active = matches.filter((a) => a.is_active);
    if (active.length > 1) {
      const options = active.map((a) => `${list.indexOf(a) + 1} (${a.username ?? "Unknown"})`).join(", ");
      throw new Error(
        `Several ${formatPlatformName(normalized)} accounts are connected: ${options}. Use the account ID instead of the platform name.`,
      );
    }
    const match = active[0] ?? matches[0];
    if (match && !ids.includes(match.id)) ids.push(match.id);
  }
  return ids;
}

export function resolveAccountRefs(
  refs: string[],
  accounts?: ConnectedAccount[],
): string[] {
  const list = accounts ?? cachedAccounts;
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const ref of refs) {
    const num = Number(ref);
    if (!Number.isNaN(num) && Number.isInteger(num) && String(num) === ref.trim()) {
      const id = resolveAliasToId(num, list);
      if (id) ids.push(id);
      else unmatched.push(ref);
    } else if (isUuid(ref.trim())) {
      const match = list.find((a) => a.id.toLowerCase() === ref.trim().toLowerCase());
      if (match) ids.push(match.id);
      else unmatched.push(ref);
    } else {
      const platformIds = resolvePlatformToIds([ref], list);
      if (platformIds.length === 0) unmatched.push(ref);
      else ids.push(...platformIds);
    }
  }
  if (unmatched.length > 0) {
    throw new Error(
      `No matching accounts for: ${unmatched.join(", ")}. Run \`social0 accounts\` to see available IDs/platforms.`,
    );
  }
  return [...new Set(ids)];
}

export function findAliasById(id: string, accounts?: ConnectedAccount[]): number | null {
  const list = accounts ?? cachedAccounts;
  const index = list.findIndex((a) => a.id === id);
  return index >= 0 ? index + 1 : null;
}
