import { listPosts, deletePost, publishPost, schedulePost } from "../api/posts.js";
import ora from "ora";
import { printOutput, success, truncate } from "../utils/output.js";
import { exitWithError } from "../utils/errors.js";
import { resolvePostId, shortId } from "../utils/ids.js";
import {
  applyGlobalOptions,
  getFormat,
  withSpinner,
  confirmAction,
  getTimezone,
  finishPublish,
  report,
  scheduleTimeParser,
} from "./helpers.js";
import { nextCommand } from "../config/settings.js";
import type { GlobalOptions } from "../types/index.js";

export async function draftsCommand(
  action: string | undefined,
  draftId: string | undefined,
  opts: GlobalOptions & { time?: string; yes?: boolean },
): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    if (!action || action === "list") {
      const result = await listPosts({ status: "draft", limit: 50 });
      if (format === "json" || format === "yaml") {
        printOutput(result, format);
        return;
      }

      const rows = result.data.map((p) => ({
        ID: p.id,
        CONTENT: truncate(p.content, 60),
        CREATED: p.created_at ? new Date(p.created_at).toLocaleDateString() : "—",
      }));
      printOutput(rows, "table");
      if (result.data.length > 0) {
        console.log("");
        console.log(`  ${nextCommand("social0 drafts publish <id>")}`);
        console.log(`  ${nextCommand('social0 drafts schedule <id> --time "tomorrow 9am"')}`);
      }
      return;
    }

    if (!draftId) {
      console.error(`Usage: social0 drafts ${action} <draft-id>`);
      process.exit(1);
    }

    const id = await resolvePostId(draftId);

    if (action === "delete") {
      if (!opts.yes) {
        const confirmed = await confirmAction(`Delete draft ${shortId(id)}… (${id})?`);
        if (!confirmed) return;
      }
      await withSpinner("Deleting...", () => deletePost(id));
      report(opts, "Draft deleted.", { id, deleted: true });
      return;
    }

    if (action === "publish") {
      if (opts.time) throw new Error("`drafts publish` publishes now. To post later: social0 drafts schedule <id> --time <when>");
      const spinner = ora("Publishing draft...").start();
      const result = await publishPost(id);
      await finishPublish(spinner, result, format);
      return;
    }

    if (action === "schedule") {
      if (!opts.time) {
        console.error("Usage: social0 drafts schedule <id> --time <when>");
        process.exit(1);
      }
      const scheduledAt = (await scheduleTimeParser())(opts.time);
      const result = await withSpinner("Scheduling...", () =>
        schedulePost(id, { scheduledAt, timezone: getTimezone() }),
      );
      if (format !== "table") printOutput(result, format);
      else success(`Draft scheduled for ${result.scheduled_at}`);
      return;
    }

    console.error(`Unknown drafts action: ${action}`);
    process.exit(1);
  } catch (err) {
    exitWithError(err);
  }
}
