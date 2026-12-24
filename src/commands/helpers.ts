import { checkbox, confirm, input, password, select } from "@inquirer/prompts";
import ora, { type Ora } from "ora";
import type { GlobalOptions, JobStatusResponse, OutputFormat } from "../types/index.js";
import { resolveOutputFormat } from "../config/settings.js";
import { setVerbose } from "../utils/verbose.js";
import { listAccounts } from "../api/accounts.js";
import { pollUntilComplete } from "../api/jobs.js";
import { formatApiError } from "../utils/errors.js";
import { printOutput, sanitizeForTerminal } from "../utils/output.js";
import {
  buildAliases,
  formatAccountLabel,
  formatPlatformName,
  setAccountCache,
} from "../utils/aliases.js";
import { loadConfig } from "../config/settings.js";

export function applyGlobalOptions(opts: GlobalOptions): void {
  setVerbose(!!opts.verbose);
}

export function getFormat(opts: GlobalOptions) {
  return resolveOutputFormat(opts);
}

export async function ensureAccounts(): Promise<ReturnType<typeof buildAliases>> {
  const accounts = await listAccounts();
  setAccountCache(accounts);
  return buildAliases(accounts);
}

export async function promptAccountSelection(message = "Which accounts should this post be sent to?"): Promise<string[]> {
  const aliases = await ensureAccounts();
  if (aliases.length === 0) {
    throw new Error("No connected accounts. Run `social0 accounts connect <platform>` first.");
  }

  const selected = await checkbox({
    message,
    choices: aliases.map((a) => ({
      name: formatAccountLabel(a),
      value: a.account.id,
      checked: a.account.is_active && a.account.token_status === "active",
    })),
    pageSize: 15,
  });

  if (selected.length === 0) {
    throw new Error("Select at least one account.");
  }
  return selected;
}

export async function promptContent(defaultValue = ""): Promise<string> {
  const content = await input({
    message: "What is the post content?",
    default: defaultValue || undefined,
  });
  if (!content.trim()) throw new Error("Content cannot be empty.");
  return content.trim();
}

export async function promptSchedule(): Promise<string | undefined> {
  const schedule = await input({
    message: "When should this post be sent? (leave blank for now)",
  });
  return schedule.trim() || undefined;
}

export async function promptApiKey(): Promise<string> {
  const key = await password({
    message: "Enter your Social0 API key (sk_live_...)",
    mask: "•",
    validate: (v) => {
      if (!v.startsWith("sk_live_") && !v.startsWith("s0_live_")) {
        return "API key must start with sk_live_";
      }
      return true;
    },
  });
  return key;
}

export async function withSpinner<T>(text: string, fn: () => Promise<T>): Promise<T> {
  const spinner = ora(text).start();
  try {
    const result = await fn();
    spinner.succeed();
    return result;
  } catch (err) {
    spinner.fail();
    throw err;
  }
}

export function formatAccountsTable(aliases: ReturnType<typeof buildAliases>) {
  return aliases.map((a) => ({
    ID: a.alias,
    PLATFORM: formatPlatformName(a.account.platform),
    NAME: a.account.username ?? "—",
    HANDLE: a.account.username ? `@${a.account.username}` : "—",
    STATUS: a.account.token_status,
  }));
}

export function getTimezone(): string {
  return loadConfig().defaultTimezone;
}

export async function confirmAction(message: string): Promise<boolean> {
  return confirm({ message, default: false });
}

export async function selectFromList<T extends string>(
  message: string,
  choices: Array<{ name: string; value: T }>,
): Promise<T> {
  return select({ message, choices });
}

/**
 * Follow an accepted publish job to its end and report what really happened.
 * The post is already on its way here, so a failed status check must not read
 * as a failed publish: running the command again would post twice.
 */
export async function finishPublish(
  spinner: Ora,
  queued: { tracking_id: string; warning?: string },
  format: OutputFormat,
): Promise<void> {
  let final: JobStatusResponse;
  try {
    final = await pollUntilComplete(queued.tracking_id, (s) => {
      spinner.text = `Publishing... ${s.completed}/${s.total}`;
    });
  } catch (err) {
    spinner.fail("Could not check the publish status.");
    throw new Error(
      `${formatApiError(err)}\n\nThe post was already accepted, so do not publish it again. Check it with:\n  social0 status ${queued.tracking_id}`,
    );
  }

  // The API cannot re-send to an account that already failed; only the dashboard can.
  const retry = "Retry the failed accounts from the post in your Social0 dashboard.";
  if (final.status === "failed") {
    spinner.fail(sanitizeForTerminal(`Publishing failed${final.failure_reason ? `: ${final.failure_reason}` : "."}`));
    process.exitCode = 1;
  } else if (final.status === "partial") {
    spinner.warn(`Published to some accounts, others failed. ${retry}`);
  } else if (queued.warning) {
    spinner.warn(`Only part of this post was queued. ${retry}`);
  } else {
    spinner.succeed("Post sent successfully!");
  }
  if (queued.warning) console.error(sanitizeForTerminal(queued.warning));

  if (format !== "table") {
    printOutput(final, format);
    return;
  }
  console.log("");
  printOutput(
    final.platform_statuses.map((ps) => ({
      PLATFORM: formatPlatformName(ps.platform),
      STATUS:
        ps.phase.includes("success") || ps.phase === "completed"
          ? "success"
          : ps.phase.includes("fail")
            ? "failed"
            : "publishing",
      DETAIL: ps.error ?? ps.message ?? "-",
    })),
    "table",
  );
}

/** Send batch items in order; if one fails, say how many already went through. */
export async function sendBatch<T, R>(items: T[], send: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) {
    try {
      results.push(await send(item));
    } catch (err) {
      if (results.length === 0) throw err;
      throw new Error(
        `${formatApiError(err)}\n\n${results.length} of ${items.length} items were already created. Remove them from the file before running it again, or they will be created twice.`,
      );
    }
  }
  return results;
}
