import ora from "ora";
import { publishPost, publishNow, listPosts, schedulePost } from "../api/posts.js";
import { printOutput, success } from "../utils/output.js";
import { exitWithError } from "../utils/errors.js";
import { readStdin, parseMarkdownFrontMatter, readFileContent } from "../utils/files.js";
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
} from "./helpers.js";
import { resolveAccountRefs } from "../utils/aliases.js";
import type { GlobalOptions } from "../types/index.js";
import { parseNaturalTime } from "../utils/dates.js";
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

    if (target?.endsWith(".md")) {
      const parsed = parseMarkdownFrontMatter(readFileContent(target));
      const aliases = await ensureAccounts();
      const platforms = opts.platform?.length ? opts.platform : parsed.platforms;
      const schedule = opts.schedule ?? parsed.schedule;
      const platformIds = platforms
        ? resolveAccountRefs(platforms, aliases.map((a) => a.account))
        : await promptAccountSelection();

      if (schedule) {
        const result = await withSpinner("Scheduling...", () =>
          scheduleContent({
            content: parsed.content,
            platforms: platformIds,
            media: opts.media,
            scheduledAt: parseNaturalTime(schedule, getTimezone()),
            timezone: getTimezone(),
          }),
        );
        if (format !== "table") printOutput(result, format);
        else success(`Scheduled for ${result.scheduled_at}`);
        return;
      }

      const spinner = ora("Publishing...").start();
      const result = await publishNow({ content: parsed.content, platforms: platformIds, media: opts.media });
      await finishPublish(spinner, result, format);
      return;
    }

    if (target && !target.includes("*") && !target.endsWith(".json")) {
      if (opts.platform?.length || opts.media?.length) {
        throw new Error(
          "--platform and --media do not apply to a saved post: it publishes with its own accounts and media. Change it first (`social0 post edit <id>` or the dashboard), then publish.",
        );
      }
      const postId = await resolvePostId(target);
      if (opts.schedule) {
        const scheduledAt = parseNaturalTime(opts.schedule, getTimezone());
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

    if (target?.includes("*")) {
      const { readdirSync } = await import("node:fs");
      const { join } = await import("node:path");
      const dir = target.includes("/") ? target.replace(/\/[^/]*$/, "") || "." : ".";
      const pattern = target.split("/").pop() ?? target;
      const regex = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$");
      const files = readdirSync(dir).filter((f) => regex.test(f)).map((f) => join(dir, f));
      for (const file of files) {
        await publishCommand(file, opts);
      }
      return;
    }

    let content = opts.content;
    if (!content && !process.stdin.isTTY) {
      content = await readStdin();
    }
    if (!content) {
      content = await promptContent();
    }

    const aliases = await ensureAccounts();
    const platformIds = opts.platform?.length
      ? resolveAccountRefs(opts.platform, aliases.map((a) => a.account))
      : await promptAccountSelection();

    if (opts.schedule) {
      const result = await withSpinner("Scheduling...", () =>
        scheduleContent({
          content,
          platforms: platformIds,
          media: opts.media,
          scheduledAt: parseNaturalTime(opts.schedule!, getTimezone()),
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
