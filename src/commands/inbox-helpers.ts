import { ensureAccounts } from "./helpers.js";
import { resolveAccountRefs } from "../utils/aliases.js";
import { isUuid } from "../utils/uuid.js";

/**
 * Accept a raw account UUID, the numeric alias from `social0 accounts`, or a
 * platform name. Only the numeric/platform forms need the accounts round-trip.
 */
export async function resolveAccountRef(ref: string): Promise<string> {
  const trimmed = ref.trim();
  if (isUuid(trimmed)) return trimmed;
  const aliases = await ensureAccounts();
  const ids = resolveAccountRefs([trimmed], aliases.map((a) => a.account));
  const id = ids[0];
  if (!id) {
    throw new Error(
      `No matching account for "${ref}". Run \`social0 accounts\` to see IDs.`,
    );
  }
  return id;
}

/**
 * --since / --until as sent. A bare date means that whole day (UTC): the API reads it as midnight,
 * which left the last day out. What it cannot use it would quietly replace with the last 7 days.
 */
export function customRange(since: string | undefined, until: string | undefined): { since?: string; until?: string } {
  const day = (value: string | undefined, time: string) =>
    value && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? `${value.trim()}T${time}Z` : value;
  const from = day(since, "00:00:00.000");
  const to = day(until, "23:59:59.999");
  for (const [name, value] of [["--since", from], ["--until", to]] as const) {
    if (value && Number.isNaN(Date.parse(value))) throw new Error(`${name} "${value}" is not an ISO 8601 date, such as 2026-12-07.`);
  }
  if (from && Date.parse(from) >= Date.now()) throw new Error(`--since "${since}" is in the future.`);
  if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error(`--since "${since}" is not before --until "${until}".`);
  return { since: from, until: to };
}
