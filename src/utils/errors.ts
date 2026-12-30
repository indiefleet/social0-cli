import chalk from "chalk";
import type { Social0ApiError } from "../api/client.js";
import { resolveWorkspaceId } from "../config/settings.js";
import { sanitizeForTerminal } from "./output.js";

const ERROR_HINTS: Record<string, string> = {
  invalid_api_key: "Your API key is invalid or expired. Run `social0 login` to set a new key.",
  forbidden: "This action is not allowed for you: the message above says why.",
  not_found: "The requested resource was not found.",
  validation_error: "The request data is invalid. Check your input and try again.",
  rate_limit_exceeded: "Rate limit exceeded. Wait a moment and try again.",
  idempotency_conflict: "A duplicate publish request is already in progress.",
  idempotency_key_reused: "That idempotency key was already used for a different request. Use a new key.",
};

export function formatApiError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);

  if (err.name === "Social0ApiError") {
    const apiErr = err as Social0ApiError;
    const code = apiErr.code ?? "unknown";
    const refused = typeof apiErr.body?.error === "object" ? (apiErr.body.error.details as { required_permission?: string } | undefined) : undefined;
    // Only a refused role names a permission: a lapsed team plan is a 403 too.
    const workspaceId = apiErr.status === 403 && refused?.required_permission ? resolveWorkspaceId() : undefined;
    const hint = workspaceId
      ? `Your role in workspace ${workspaceId} does not allow this. See \`social0 workspaces\` for your permissions, or switch back with \`social0 workspaces use --personal\`.`
      : ERROR_HINTS[code];
    const lines = [
      chalk.red.bold("Error:"),
      "",
      apiErr.message,
    ];

    if (hint) {
      lines.push("", chalk.dim("Hint:"), hint);
    }

    const body = typeof apiErr.body?.error === "object" ? apiErr.body.error : undefined;
    const details = body?.details ?? body?.issues;
    if (details !== undefined && details !== null) {
      lines.push("", chalk.dim("Details:"), sanitizeForTerminal(JSON.stringify(details)));
    }

    if (code === "invalid_api_key" || apiErr.message.toLowerCase().includes("expired")) {
      lines.push("", chalk.dim("Reconnect accounts:"), "  social0 accounts connect <platform>");
    }

    if (apiErr.status === 429) {
      lines.push(
        "",
        apiErr.retryAfterSec != null
          ? `Retry after ${apiErr.retryAfterSec}s. Live analytics and inbox reads share a per-minute budget with the dashboard.`
          : "Live analytics and inbox reads share a per-minute budget with the dashboard; wait a minute and retry.",
        chalk.dim("Use --verbose to see the automatic retries the CLI already made."),
      );
    }

    return lines.join("\n");
  }

  if (err.message.includes("fetch failed") || err.message.includes("ECONNREFUSED")) {
    return [
      chalk.red.bold("Unable to connect to Social0 API."),
      "",
      "Check your internet connection and API URL:",
      "  social0 config get apiUrl",
      "",
      "Or run diagnostics:",
      "  social0 doctor",
    ].join("\n");
  }

  return err.message;
}

export function exitWithError(err: unknown): never {
  console.error(formatApiError(err));
  process.exit(1);
}
