import chalk from "chalk";
import { connectAccount, disconnectAccount } from "../api/accounts.js";
import { printOutput, success, info } from "../utils/output.js";
import { exitWithError } from "../utils/errors.js";
import {
  applyGlobalOptions,
  ensureAccounts,
  formatAccountsTable,
  getFormat,
  confirmAction,
  report,
} from "./helpers.js";
import {
  resolveAccountRefs,
  formatPlatformName,
  normalizePlatformName,
  setAccountCache,
} from "../utils/aliases.js";
import type { GlobalOptions } from "../types/index.js";
import { SUPPORTED_PLATFORMS } from "../types/index.js";

export async function accountsCommand(
  action: string | undefined,
  arg: string | undefined,
  opts: GlobalOptions & { yes?: boolean },
): Promise<void> {
  applyGlobalOptions(opts);
  const format = getFormat(opts);

  try {
    if (!action || action === "list") {
      const aliases = await ensureAccounts();
      if (aliases.length === 0 && format === "table") {
        info("No connected accounts.");
        console.log("");
        console.log("  Connect an account:");
        console.log("    social0 accounts connect linkedin");
        console.log("    social0 accounts connect instagram");
        console.log("  X, Bluesky and Mastodon: https://social0.app/dashboard/connections");
        return;
      }
      const rows = formatAccountsTable(aliases);
      printOutput(format === "table" ? rows : rows.map((row, i) => ({ ...row, ACCOUNT_ID: aliases[i].account.id })), format);
      if (format === "table") {
        console.log("");
        console.log(chalk.dim("  Use account IDs (1, 2, 3...) or platform names when creating posts."));
        console.log(chalk.dim("  IDs follow connection order (stable). Prefer --platform facebook if unsure."));
      }
      return;
    }

    if (action === "connect") {
      if (!arg) {
        console.error("Usage: social0 accounts connect <platform>");
        const linkable = SUPPORTED_PLATFORMS.filter((p) => p !== "twitter_x" && p !== "bluesky" && p !== "mastodon");
        console.error(`Platforms: ${linkable.map(formatPlatformName).join(", ")}`);
        console.error("Connect X, Bluesky and Mastodon at https://social0.app/dashboard/connections");
        process.exit(1);
      }
      const platform = normalizePlatformName(arg);
      const result = await connectAccount(platform);
      if (format !== "table") {
        printOutput(result, format);
        return;
      }
      success("Authorization URL generated.");
      console.log("");
      console.log(result.authorization_url);
      console.log("");
      console.log(chalk.dim("  Open this URL in your browser to connect your account."));
      return;
    }

    if (action === "disconnect") {
      if (!arg) {
        console.error("Usage: social0 accounts disconnect <id>");
        console.error("  Use the ID from `social0 accounts` (1, 2, 3), the account UUID or the platform name");
        process.exit(1);
      }
      const aliases = await ensureAccounts();
      // For a name, publishing picks the active account; here that would remove the one that works.
      const named = aliases.filter((a) => a.account.platform === normalizePlatformName(arg));
      if (named.length > 1) {
        throw new Error(`Several ${formatPlatformName(named[0].account.platform)} accounts are connected: ${named.map((a) => `${a.alias} (${a.account.username ?? "Unknown"})`).join(", ")}. Use the account ID.`);
      }
      const accountId = resolveAccountRefs([arg], aliases.map((a) => a.account))[0];
      const account = aliases.find((a) => a.account.id === accountId);
      const label = account ? `${formatPlatformName(account.account.platform)}${account.account.username ? ` @${account.account.username}` : ""}` : arg;
      if (!opts.yes) {
        const confirmed = await confirmAction(`Disconnect ${label} (account ${arg})?`);
        if (!confirmed) {
          info("Cancelled.");
          return;
        }
      }
      await disconnectAccount(accountId);
      setAccountCache([]);
      report(opts, `Disconnected account ${arg} (${label}).`, { id: accountId, disconnected: true });
      return;
    }

    console.error(`Unknown accounts action: ${action}`);
    process.exit(1);
  } catch (err) {
    exitWithError(err);
  }
}
