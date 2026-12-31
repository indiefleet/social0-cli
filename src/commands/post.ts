import ora from "ora";
import {
  createPost,
  updatePost,
  deletePost,
  listPosts,
  schedulePost,
} from "../api/posts.js";
import { printOutput, success, truncate } from "../utils/output.js";
import { exitWithError } from "../utils/errors.js";
import { readPipedPost } from "../utils/files.js";
import { resolvePost, resolvePostId, shortId } from "../utils/ids.js";
import {
  applyGlobalOptions,
  ensureAccounts,
  getFormat,
  promptAccountSelection,
  promptContent,
  promptSchedule,
  withSpinner,
  confirmAction,
  getTimezone,
  finishPublish,
  report,
  scheduleTimeParser,
} from "./helpers.js";
import {
  resolveAccountRefs,
  formatPlatformName,
} from "../utils/aliases.js";
import { nextCommand } from "../config/settings.js";
import type { GlobalOptions, PostDetail } from "../types/index.js";

interface PostCreateOptions extends GlobalOptions {
  content?: string;
  platform?: string[];
  media?: string[];
  schedule?: string;
  publish?: boolean;
}

export async function postCreateCommand(opts: PostCreateOptions): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    if (opts.publish && opts.schedule) {
      throw new Error("Use either --publish or --schedule, not both.");
    }
    const aliases = await ensureAccounts();
    let content = opts.content;
    if (!content && !process.stdin.isTTY) {
      content = await readPipedPost();
    }
    if (!content) {
      content = await promptContent();
    }

    let platformIds: string[] = [];
    if (opts.platform?.length) {
      platformIds = resolveAccountRefs(opts.platform, aliases.map((a) => a.account));
    } else {
      platformIds = await promptAccountSelection();
    }

    const payload = {
      content,
      platforms: platformIds,
      media: opts.media,
    };

    if (opts.publish) {
      const { publishNow } = await import("../api/posts.js");
      const spinner = ora("Publishing...").start();
      const result = await publishNow(payload);
      await finishPublish(spinner, result, format);
      return;
    }

    if (opts.schedule) {
      const scheduledAt = (await scheduleTimeParser())(opts.schedule);
      const { scheduleContent } = await import("../api/posts.js");
      const result = await withSpinner("Scheduling...", () =>
        scheduleContent({ ...payload, scheduledAt, timezone: getTimezone() }),
      );
      if (format !== "table") printOutput(result, format);
      else success(`Post scheduled for ${result.scheduled_at}`);
      return;
    }

    // Skip interactive schedule prompt when non-TTY or flags already supply content+platforms
    const skipSchedulePrompt =
      !process.stdin.isTTY || (!!opts.content && !!opts.platform?.length);

    const scheduleTime = skipSchedulePrompt ? undefined : await promptSchedule();

    if (scheduleTime) {
      const scheduledAt = (await scheduleTimeParser())(scheduleTime);
      const { scheduleContent } = await import("../api/posts.js");
      const result = await withSpinner("Scheduling...", () =>
        scheduleContent({ ...payload, scheduledAt, timezone: getTimezone() }),
      );
      if (format !== "table") printOutput(result, format);
      else success(`Post scheduled for ${result.scheduled_at} (ID: ${result.post_id})`);
      return;
    }

    const result = await withSpinner("Creating draft...", () => createPost(payload));
    if (format !== "table") {
      printOutput(result, format);
    } else {
      success(`Draft created (ID: ${result.id})`);
      console.log("");
      console.log(`  Publish now:    ${nextCommand(`social0 publish ${result.id}`)}`);
      console.log(`  Schedule:       ${nextCommand(`social0 schedule ${result.id} --time "tomorrow 9am"`)}`);
    }
  } catch (err) {
    exitWithError(err);
  }
}

export async function postListCommand(opts: GlobalOptions & { status?: string }): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    const result = await listPosts({ status: opts.status, limit: 50 });
    if (format === "json" || format === "yaml") {
      printOutput(result, format);
      return;
    }

    const rows = result.data.map((p) => ({
      ID: p.id,
      STATUS: p.status,
      CONTENT: truncate(p.content, 50),
      SCHEDULED: p.scheduled_at ? new Date(p.scheduled_at).toLocaleString() : "—",
      CREATED: p.created_at ? new Date(p.created_at).toLocaleDateString() : "—",
    }));
    printOutput(rows, "table");
    if (result.pagination.total > result.data.length) {
      console.log("");
      console.log(`  Showing ${result.data.length} of ${result.pagination.total} posts.`);
    }
  } catch (err) {
    exitWithError(err);
  }
}

export async function postShowCommand(postId: string, opts: GlobalOptions): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    const post = await resolvePost(postId);
    if (format === "table") {
      printOutput({
        id: post.id,
        status: post.status,
        content: post.content,
        scheduled_at: post.scheduled_at,
        created_at: post.created_at,
        media_ids: post.media_ids,
        failure_reason: post.failure_reason,
      }, "table");
      if (post.platforms?.length) {
        console.log("");
        const rows = post.platforms.map((p) => ({
          PLATFORM: formatPlatformName(p.platform),
          STATUS: p.status,
          URL: p.platform_post_url ?? "—",
        }));
        printOutput(rows, "table");
      }
    } else {
      printOutput(post, format);
    }
  } catch (err) {
    exitWithError(err);
  }
}

export async function postEditCommand(
  postId: string,
  opts: GlobalOptions & { content?: string; platform?: string[]; time?: string },
): Promise<void> {
  applyGlobalOptions(opts);

  try {
    const id = await resolvePostId(postId);
    const aliases = await ensureAccounts();
    const payload: { content?: string; platforms?: string[] } = {};
    if (opts.content) payload.content = opts.content;
    if (opts.platform?.length) {
      payload.platforms = resolveAccountRefs(opts.platform, aliases.map((a) => a.account));
    }
    if (!payload.content && !payload.platforms && !opts.time) {
      const content = await promptContent();
      payload.content = content;
    }
    // Read the time first: a bad one must not leave the text changed and the command failed.
    const scheduledAt = opts.time ? (await scheduleTimeParser())(opts.time) : undefined;
    let updated: PostDetail | undefined;
    if (payload.content || payload.platforms) {
      updated = await withSpinner("Updating post...", () => updatePost(id, payload));
      // An account can have its own text on a post; it publishes that, whatever the post's text now says.
      const captions = (updated?.metadata?.accountCaptions ?? {}) as Record<string, unknown>;
      const own = payload.content === undefined ? [] : (updated?.platforms ?? []).filter((p) => {
        const caption = captions[p.connected_account_id ?? ""];
        return typeof caption === "string" && caption.trim() !== payload.content!.trim();
      });
      if (own.length > 0) {
        console.error(`Not every account gets this text: ${own.map((p) => formatPlatformName(p.platform)).join(", ")} publishes its own. Change it in the dashboard.`);
      }
    }
    if (scheduledAt) {
      const result = await withSpinner("Rescheduling...", () =>
        schedulePost(id, { scheduledAt, timezone: getTimezone() }),
      );
      report(opts, `Post scheduled for ${result.scheduled_at}`, result);
      return;
    }
    report(opts, "Post updated.", updated);
  } catch (err) {
    exitWithError(err);
  }
}

export async function postDeleteCommand(
  postId: string,
  opts: GlobalOptions & { yes?: boolean },
): Promise<void> {
  applyGlobalOptions(opts);

  try {
    const id = await resolvePostId(postId);
    if (!opts.yes) {
      const confirmed = await confirmAction(`Delete post ${shortId(id)}… (${id})?`);
      if (!confirmed) return;
    }
    await withSpinner("Deleting...", () => deletePost(id));
    report(opts, "Post deleted.", { id, deleted: true });
  } catch (err) {
    exitWithError(err);
  }
}

export async function postInitCommand(_opts: GlobalOptions): Promise<void> {
  const template = {
    content: "Your post content here",
    platforms: [1, 2],
    media: [],
    schedule: "tomorrow 9am",
    metadata: {},
  };
  console.log(JSON.stringify(template, null, 2));
  // On stderr, so `social0 post init > post.json` is a valid file.
  console.error("");
  console.error("  platforms: use account IDs from `social0 accounts` (1, 2, 3...)");
  console.error("  Save it with `social0 post init > post.json`, then run: social0 schedule post.json");
}
