import { input, checkbox } from "@inquirer/prompts";
import { writeProjectConfig, getProjectFilePath } from "../config/project.js";
import { ensureAccounts, getFormat, getTimezone, report, scheduleTimeParser, sendBatch } from "./helpers.js";
import { readFileContent } from "../utils/files.js";
import { sanitizeForTerminal, success, truncate } from "../utils/output.js";
import { Social0ApiError } from "../api/client.js";
import type { GlobalOptions, OutputFormat, PostSummary } from "../types/index.js";

export async function linkCommand(
  opts: GlobalOptions & { platform?: string[]; format?: string },
): Promise<void> {
  const aliases = await ensureAccounts();

  let defaultPlatforms: string[];

  if (opts.platform?.length) {
    defaultPlatforms = opts.platform.map(String);
  } else if (!process.stdin.isTTY) {
    defaultPlatforms = aliases
      .filter((a) => a.account.is_active && a.account.token_status === "active")
      .map((a) => String(a.alias));
  } else {
    const platformChoices = aliases.map((a) => ({
      name: `${a.alias}. ${a.account.platform} (${a.account.username})`,
      value: String(a.alias),
    }));
    defaultPlatforms = platformChoices.length
      ? await checkbox({
          message: "Default platforms for this project:",
          choices: platformChoices,
        })
      : [];
  }

  let outputFormat: string;
  if (opts.format) {
    outputFormat = opts.format;
  } else if (!process.stdin.isTTY) {
    outputFormat = getFormat(opts);
  } else {
    outputFormat = await input({
      message: "Preferred output format (table/json/yaml):",
      default: "table",
    });
  }

  const config = {
    defaultPlatforms,
    outputFormat: (["table", "json", "yaml"].includes(outputFormat)
      ? outputFormat
      : "table") as OutputFormat,
  };

  writeProjectConfig(config);
  success(`Linked project. Config saved to ${getProjectFilePath()}`);
}

/** Between checks. Each one counts against the hourly request limit that publishing uses too. */
const POLL_MS = 15_000;

/** Run `check` until stopped, waiting out rate limits instead of polling through them. */
async function pollForever(check: () => Promise<void>): Promise<never> {
  while (true) {
    let wait = POLL_MS;
    try {
      await check();
    } catch (err) {
      // A missing, rejected or unauthorised key will not fix itself on the next tick.
      if (err instanceof Social0ApiError && (err.status === 401 || err.status === 403)) throw err;
      if (err instanceof Social0ApiError && err.status === 429) {
        const seconds = err.retryAfterSec ?? 60;
        wait = Math.max(wait, seconds * 1000);
        console.error(`Hourly request limit reached. Checking again in ${seconds}s.`);
      }
    }
    await new Promise((r) => setTimeout(r, wait));
  }
}

const preview = (post: PostSummary, max: number) => sanitizeForTerminal(truncate(post.content, max));

export async function watchCommand(_opts: GlobalOptions): Promise<void> {
  const { listPosts } = await import("../api/posts.js");
  const chalk = (await import("chalk")).default;

  console.log(chalk.dim("Watching publishing queue... (Ctrl+C to stop)"));
  console.log("");

  const seen = new Set<string>();

  await pollForever(async () => {
    const publishing = await listPosts({ status: "publishing", limit: 20 });
    for (const post of publishing.data) {
      if (!seen.has(post.id)) {
        seen.add(post.id);
        console.log(`  ⟳ ${post.id} - ${preview(post, 40)}`);
      }
    }
    const failed = await listPosts({ status: "failed", limit: 5 });
    for (const post of failed.data) {
      if (!seen.has(`fail-${post.id}`)) {
        seen.add(`fail-${post.id}`);
        console.log(chalk.red(`  ✗ ${post.id} - failed`));
      }
    }
  });
}

export async function logsCommand(_opts: GlobalOptions): Promise<void> {
  const { listPosts } = await import("../api/posts.js");
  const chalk = (await import("chalk")).default;

  console.log(chalk.dim("Live publishing events... (Ctrl+C to stop)"));
  console.log("");

  // Compared per post, not with this machine's clock: a change made while a
  // check was running, or a clock that is off, was never shown.
  const lastSeen = new Map<string, string>();
  let first = true;

  await pollForever(async () => {
    const posts = await listPosts({ limit: 100 });
    for (const post of posts.data) {
      const version = `${post.status} ${post.updated_at}`;
      const changed = lastSeen.get(post.id) !== version;
      lastSeen.set(post.id, version);
      if (first || !changed) continue;
      const ts = new Date(post.updated_at ?? Date.now()).toLocaleTimeString();
      const icon =
        post.status === "published" ? chalk.green("✓") : post.status === "failed" ? chalk.red("✗") : chalk.yellow("⟳");
      console.log(`${chalk.dim(ts)} ${icon} ${post.status} - ${preview(post, 50)}`);
    }
    first = false;
  });
}

export async function exportCommand(
  file: string | undefined,
  opts: GlobalOptions,
): Promise<void> {
  const { listPosts } = await import("../api/posts.js");
  const { writeFileSync } = await import("node:fs");

  const posts: PostSummary[] = [];
  for (let page = 1; ; page++) {
    const result = await listPosts({ limit: 100, page });
    posts.push(...result.data);
    if (result.data.length === 0 || page >= result.pagination.total_pages) break;
  }
  const output = JSON.stringify(posts, null, 2);

  if (file) {
    writeFileSync(file, output);
    success(`Exported ${posts.length} posts to ${file}`);
  } else {
    console.log(output);
  }
}

export async function importCommand(
  file: string | undefined,
  opts: GlobalOptions,
): Promise<void> {
  const { createPost, scheduleContent } = await import("../api/posts.js");
  const { resolveAccountRefs } = await import("../utils/aliases.js");

  if (!file) {
    console.error("Usage: social0 import <file.json>");
    process.exit(1);
  }

  const parsed = JSON.parse(readFileContent(file)) as unknown;
  const posts = Array.isArray(parsed) ? parsed : [parsed];

  const aliases = await ensureAccounts();
  const tz = getTimezone();
  const parseTime = await scheduleTimeParser();

  // Read every item before creating any, so a bad one cannot leave half the
  // file imported.
  const items = (posts as Array<{
    content: string;
    platforms?: Array<string | number>;
    schedule?: string;
    scheduled_at?: string;
    scheduledAt?: string;
    status?: string;
    timezone?: string;
    media?: string[];
    /** The name `export` writes. */
    media_ids?: string[];
    metadata?: Record<string, unknown>;
    platform_options?: Record<string, unknown>;
  }>).map((post, i) => {
    if (!post?.platforms?.length) {
      throw new Error(
        `Item ${i + 1} has no "platforms". \`export\` does not include them: add the account IDs or platform names to post to.`,
      );
    }
    // An exported draft carries the time it was planned for; importing it must not schedule it.
    const planned = post.status === "draft" ? undefined : (post.scheduled_at ?? post.scheduledAt);
    const scheduleRaw = post.schedule ?? planned;
    return {
      content: post.content,
      platforms: resolveAccountRefs(
        post.platforms.map(String),
        aliases.map((a) => a.account),
      ),
      media: post.media ?? post.media_ids,
      metadata: post.metadata,
      platform_options: post.platform_options,
      scheduledAt: scheduleRaw ? parseTime(scheduleRaw, post.timezone) : undefined,
      timezone: post.timezone ?? tz,
    };
  });

  const table = getFormat(opts) === "table";
  const results = await sendBatch(items, async ({ scheduledAt, timezone, ...post }) => {
    if (scheduledAt) {
      const result = await scheduleContent({ ...post, scheduledAt, timezone });
      if (table) success(`Imported scheduled post ${result.post_id} for ${result.scheduled_at}`);
      return result;
    }
    const result = await createPost(post);
    if (table) success(`Imported post ${result.id}`);
    return result;
  });
  if (!table) report(opts, "", results);
}
