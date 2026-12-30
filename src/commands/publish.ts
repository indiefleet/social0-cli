import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import ora from "ora";
import { publishPost, publishNow, listPosts, schedulePost } from "../api/posts.js";
import { printOutput, success } from "../utils/output.js";
import { exitWithError, formatApiError } from "../utils/errors.js";
import { readPipedPost, parseMarkdownFrontMatter, readFileContent } from "../utils/files.js";
import { resolvePostId } from "../utils/ids.js";
import {
  applyGlobalOptions,
  ensureAccounts,
  getFormat,
  promptAccountSelection,
  promptContent,
  withSpinner,
  getTimezone,
  finishPublish,
  scheduleTimeParser,
} from "./helpers.js";
import { resolveAccountRefs } from "../utils/aliases.js";
import type { GlobalOptions } from "../types/index.js";
import { scheduleContent } from "../api/posts.js";

interface PublishOptions extends GlobalOptions {
  content?: string;
  platform?: string[];
  media?: string[];
  schedule?: string;
}

export async function publishCommand(
  target: string | undefined,
  opts: PublishOptions,
): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    if (target === "latest") {
      const posts = await listPosts({ status: "draft", limit: 1 });
      if (posts.data.length === 0) {
        console.error("No drafts found.");
        process.exit(1);
      }
      target = posts.data[0].id;
    }

    if (target && opts.content) {
      throw new Error("Pass either a target or --content, not both.");
    }

    if (target?.includes("*")) {
      const files = matchFiles(target);
      if (files.length === 0) throw new Error(`No files match ${target}`);
      await publishMarkdownFiles(files, opts);
      return;
    }
    if (target?.endsWith(".md")) {
      await publishMarkdownFiles([target], opts);
      return;
    }
    if (target?.endsWith(".json")) {
      throw new Error(`\`publish\` does not read JSON files. Use \`social0 schedule ${target}\` or \`social0 import ${target}\`.`);
    }

    if (target) {
      if (opts.platform?.length || opts.media?.length) {
        throw new Error(
          "--platform and --media do not apply to a saved post: it publishes with its own accounts and media. Change it first (`social0 post edit <id>` or the dashboard), then publish.",
        );
      }
      const postId = await resolvePostId(target);
      if (opts.schedule) {
        const scheduledAt = (await scheduleTimeParser())(opts.schedule);
        const result = await withSpinner("Scheduling...", () =>
          schedulePost(postId, { scheduledAt, timezone: getTimezone() }),
        );
        if (format !== "table") printOutput(result, format);
        else success(`Scheduled for ${result.scheduled_at}`);
        return;
      }
      const spinner = ora("Publishing...").start();
      const result = await publishPost(postId);
      await finishPublish(spinner, result, format);
      return;
    }

    let content = opts.content;
    if (!content && !process.stdin.isTTY) {
      content = await readPipedPost();
    }
    if (!content) {
      content = await promptContent();
    }

    const aliases = await ensureAccounts();
    const platformIds = opts.platform?.length
      ? resolveAccountRefs(opts.platform, aliases.map((a) => a.account))
      : await promptAccountSelection();

    if (opts.schedule) {
      const scheduledAt = (await scheduleTimeParser())(opts.schedule);
      const result = await withSpinner("Scheduling...", () =>
        scheduleContent({
          content,
          platforms: platformIds,
          media: opts.media,
          scheduledAt,
          timezone: getTimezone(),
        }),
      );
      if (format !== "table") printOutput(result, format);
      else success(`Scheduled for ${result.scheduled_at}`);
      return;
    }

    const spinner = ora("Publishing...").start();
    const result = await publishNow({
      content,
      platforms: platformIds,
      media: opts.media,
    });
    await finishPublish(spinner, result, format);
  } catch (err) {
    exitWithError(err);
  }
}

/** Files in one directory whose name matches a pattern with `*`. */
function matchFiles(pattern: string): string[] {
  const dir = dirname(pattern);
  const name = new RegExp(
    `^${basename(pattern).split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`,
  );
  return readdirSync(dir)
    .filter((file) => name.test(file))
    .sort()
    .map((file) => join(dir, file));
}

/** Read every file before sending any, so a broken one cannot leave the set half published. */
async function publishMarkdownFiles(files: string[], opts: PublishOptions): Promise<void> {
  const format = getFormat(opts);
  const other = files.find((file) => !file.endsWith(".md"));
  if (other) throw new Error(`Only .md files can be published from a pattern, and it matches ${other}`);

  const accounts = (await ensureAccounts()).map((a) => a.account);
  const posts = [];
  let parseTime: ((input: string) => string) | undefined;
  for (const file of files) {
    const parsed = parseMarkdownFrontMatter(readFileContent(file));
    const platforms = opts.platform?.length ? opts.platform : parsed.platforms;
    const schedule = opts.schedule ?? parsed.schedule;
    try {
      posts.push({
        file,
        payload: {
          content: parsed.content,
          platforms: platforms ? resolveAccountRefs(platforms, accounts) : await promptAccountSelection(),
          media: opts.media ?? parsed.media,
          metadata: parsed.metadata,
          platform_options: parsed.platform_options,
        },
        // --schedule is in the usual timezone; the file's time is in the one the file names.
        timezone: opts.schedule ? undefined : parsed.timezone,
        scheduledAt: schedule ? (parseTime ??= await scheduleTimeParser())(schedule, opts.schedule ? undefined : parsed.timezone) : undefined,
      });
    } catch (err) {
      if (files.length === 1) throw err;
      throw new Error(`${file}: ${formatApiError(err)}\n\nNothing was sent.`);
    }
  }

  const accepted: string[] = [];
  const results: unknown[] | undefined = files.length > 1 && format !== "table" ? [] : undefined;
  for (const { file, payload, scheduledAt, timezone } of posts) {
    try {
      if (scheduledAt) {
        const result = await withSpinner("Scheduling...", () =>
          scheduleContent({ ...payload, scheduledAt, timezone: timezone ?? getTimezone() }),
        );
        accepted.push(file);
        if (results) results.push(result);
        else if (format !== "table") printOutput(result, format);
        else success(`Scheduled for ${result.scheduled_at}`);
      } else {
        const spinner = ora("Publishing...").start();
        const result = await publishNow(payload);
        accepted.push(file);
        await finishPublish(spinner, result, format, results);
      }
    } catch (err) {
      if (results?.length) printOutput(results, format);
      if (files.length === 1 || accepted.length === 0) throw err;
      throw new Error(
        `${file}: ${formatApiError(err)}\n\nAlready sent, so leave these out when you run it again: ${accepted.join(", ")}`,
      );
    }
  }
  if (results) printOutput(results, format);
}
