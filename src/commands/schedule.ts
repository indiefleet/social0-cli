import { schedulePost, scheduleContent } from "../api/posts.js";
import { success } from "../utils/output.js";
import { exitWithError } from "../utils/errors.js";
import { formatScheduleHelp } from "../utils/dates.js";
import { resolvePostId } from "../utils/ids.js";
import { readFileContent } from "../utils/files.js";
import {
  applyGlobalOptions,
  ensureAccounts,
  getFormat,
  promptContent,
  promptAccountSelection,
  withSpinner,
  getTimezone,
  sendBatch,
  scheduleTimeParser,
} from "./helpers.js";
import { resolveAccountRefs } from "../utils/aliases.js";
import { printOutput } from "../utils/output.js";
import type { GlobalOptions } from "../types/index.js";

interface ScheduleOptions extends GlobalOptions {
  time?: string;
  content?: string;
  platform?: string[];
}

interface ScheduleItem {
  content: string;
  platforms: Array<string | number>;
  schedule: string;
  media?: string[];
  /** The names `export` and the API use. */
  media_ids?: string[];
  scheduled_at?: string;
  timezone?: string;
  scheduledAt?: string;
  metadata?: Record<string, unknown>;
  platform_options?: Record<string, unknown>;
}

function normalizeScheduleBatch(parsed: unknown): ScheduleItem[] {
  const items = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of items) {
    if (!item || typeof item !== "object") {
      throw new Error("Schedule JSON must be an object or array of objects.");
    }
    const row = item as Partial<ScheduleItem>;
    row.schedule ??= row.scheduled_at ?? row.scheduledAt;
    row.media ??= row.media_ids;
    if (!row.content || !row.schedule || !row.platforms) {
      throw new Error(
        'Each schedule item needs "content", "platforms", and "schedule".',
      );
    }
  }
  return items as ScheduleItem[];
}

export async function scheduleCommand(
  target: string | undefined,
  opts: ScheduleOptions,
): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    if (target && (opts.content || opts.platform?.length)) {
      throw new Error("--content and --platform do not apply to a saved post or a file. Change it first (`social0 post edit <id>`), then schedule it.");
    }
    if (target?.endsWith(".json")) {
      if (opts.time) throw new Error("A JSON file has its own times: set \"schedule\" in each item instead of passing --time.");
      const parsed = JSON.parse(readFileContent(target)) as unknown;
      const batch = normalizeScheduleBatch(parsed);
      const aliases = await ensureAccounts();
      // Read every item before sending any: failing on item 3 used to leave 1
      // and 2 scheduled, and fixing the file and re-running scheduled them twice.
      const parseTime = await scheduleTimeParser();
      const payloads = batch.map((item) => ({
        content: item.content,
        media: item.media,
        metadata: item.metadata,
        platform_options: item.platform_options,
        platforms: resolveAccountRefs(item.platforms.map(String), aliases.map((a) => a.account)),
        scheduledAt: parseTime(item.schedule, item.timezone),
        timezone: item.timezone ?? getTimezone(),
      }));
      const results = await sendBatch(payloads, async (payload) => {
        const result = await scheduleContent(payload);
        if (format === "table") success(`Scheduled post ${result.post_id} for ${result.scheduled_at}`);
        return result;
      });
      if (format !== "table") printOutput(results, format);
      return;
    }

    if (!opts.time) {
      console.error("Usage: social0 schedule <draft-id> --time <when>");
      console.error("");
      console.error(formatScheduleHelp());
      process.exit(1);
    }

    const scheduledAt = (await scheduleTimeParser())(opts.time);

    if (target) {
      const postId = await resolvePostId(target);
      const result = await withSpinner("Scheduling...", () =>
        schedulePost(postId, { scheduledAt, timezone: getTimezone() }),
      );
      if (format !== "table") printOutput(result, format);
      else success(`Post scheduled for ${result.scheduled_at}`);
      return;
    }

    const content = opts.content ?? (await promptContent());
    const aliases = await ensureAccounts();
    const platformIds = opts.platform?.length
      ? resolveAccountRefs(opts.platform, aliases.map((a) => a.account))
      : await promptAccountSelection();

    const result = await withSpinner("Scheduling...", () =>
      scheduleContent({
        content,
        platforms: platformIds,
        scheduledAt,
        timezone: getTimezone(),
      }),
    );
    if (format !== "table") printOutput(result, format);
    else success(`Post scheduled for ${result.scheduled_at}`);
  } catch (err) {
    exitWithError(err);
  }
}
