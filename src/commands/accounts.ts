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
  resolveAliasToId,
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
        console.error("  Use the numeric ID from `social0 accounts` (e.g. 1, 2, 3)");
        process.exit(1);
      }
      const aliases = await ensureAccounts();
      const aliasNum = Number(arg);
      const accountId = resolveAliasToId(aliasNum, aliases.map((a) => a.account));
      if (!accountId) {
        console.error(`Account ID ${arg} not found. Run \`social0 accounts\` to see available IDs.`);
        process.exit(1);
      }
      const account = aliases.find((a) => a.alias === aliasNum);
      const label = account ? formatPlatformName(account.account.platform) : arg;
      if (!opts.yes) {
        const confirmed = await confirmAction(`Disconnect ${label} (account #${arg})?`);
        if (!confirmed) {
          info("Cancelled.");
          return;
        }
      }
      await disconnectAccount(accountId);
      setAccountCache([]);
      report(opts, `Disconnected account #${arg} (${label}).`, { id: accountId, disconnected: true });
      return;
    }

    console.error(`Unknown accounts action: ${action}`);
    process.exit(1);
  } catch (err) {
    exitWithError(err);
  }
}
