import { listPosts, getPost } from "../api/posts.js";
import { isUuid } from "./uuid.js";
import type { PostDetail, PostSummary } from "../types/index.js";

/** Fewest characters of a post ID taken as a prefix. */
const MIN_PREFIX = 6;

export { isUuid };

/** Short prefix for display-only confirmations (never for commands). */
export function shortId(id: string, len = 8): string {
  return id.slice(0, len);
}

/**
 * Resolve a full UUID or unique ID prefix to a post ID.
 * Lists recent posts when given a short prefix so `social0 publish 76fd5d64` works.
 */
export async function resolvePostId(ref: string): Promise<string> {
  const trimmed = ref.trim();
  if (!trimmed) {
    throw new Error("Post ID is required.");
  }
  if (isUuid(trimmed)) {
    return trimmed;
  }

  // Short refs are not looked up: `drafts` numbers its rows, and "1" used to
  // publish or delete whichever post had an ID starting with 1.
  if (!/^[0-9a-f-]+$/i.test(trimmed) || trimmed.length < MIN_PREFIX) {
    throw new Error(
      `"${trimmed}" is not a post ID. Use the ID from \`social0 post list\` or \`social0 drafts\`, or at least its first ${MIN_PREFIX} characters.`,
    );
  }

  const matches = await findPostsByPrefix(trimmed);
  if (matches.length === 1) return matches[0].id;
  if (matches.length === 0) {
    throw new Error(
      `Post not found for "${trimmed}". Use the full UUID from \`social0 post list --json\` or \`social0 export\`.`,
    );
  }
  throw new Error(
    `Ambiguous post ID prefix "${trimmed}" matches ${matches.length} posts. Use a longer prefix or the full UUID.`,
  );
}

async function findPostsByPrefix(prefix: string): Promise<PostSummary[]> {
  const lower = prefix.toLowerCase();
  const seen = new Map<string, PostSummary>();

  // Cover common status filters; unfiltered list may omit drafts depending on API defaults
  for (const status of [undefined, "draft", "scheduled"] as const) {
    const result = await listPosts({ status, limit: 100 });
    for (const post of result.data) {
      if (post.id.toLowerCase().startsWith(lower)) {
        seen.set(post.id, post);
      }
    }
  }

  return [...seen.values()];
}

export async function resolvePost(ref: string): Promise<PostDetail> {
  const id = await resolvePostId(ref);
  return getPost(id);
}
