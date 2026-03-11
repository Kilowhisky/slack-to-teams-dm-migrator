import { SlackClient } from "./client";
import { logger } from "../utils/logger";
import type { SlackDMConversation, SlackConversationType } from "../state/types";

export interface FetchDMsOptions {
  types: "im" | "mpim" | "im,mpim";
  skipBotDms: boolean;
}

export async function fetchDMConversations(
  client: SlackClient,
  options: FetchDMsOptions
): Promise<SlackDMConversation[]> {
  const conversations: SlackDMConversation[] = [];
  let cursor: string | undefined;

  logger.info(`Fetching DM conversations (types: ${options.types})...`);

  do {
    const result = await client.limiter.schedule(() =>
      client.web.conversations.list({
        types: options.types,
        limit: 200,
        cursor,
        exclude_archived: false,
      })
    );

    if (result.channels) {
      for (const ch of result.channels) {
        const isIm = !!(ch as Record<string, unknown>).is_im;
        const isMpim = !!(ch as Record<string, unknown>).is_mpim;
        const type: SlackConversationType = isIm ? "im" : "mpim";

        if (!isIm && !isMpim) continue;

        conversations.push({
          id: ch.id as string,
          type,
          participants: [], // Will be populated below
          name: (ch as Record<string, unknown>).name as string | undefined,
          created: ((ch as Record<string, unknown>).created as number) || 0,
        });
      }
    }

    cursor =
      (result.response_metadata as Record<string, string> | undefined)?.next_cursor ||
      undefined;
  } while (cursor);

  logger.info(`Found ${conversations.length} DM conversations`);

  // Fetch members for each conversation
  logger.info("Resolving conversation participants...");
  for (let i = 0; i < conversations.length; i++) {
    const conv = conversations[i];
    try {
      const members = await client.limiter.schedule(() =>
        client.web.conversations.members({
          channel: conv.id,
          limit: 100,
        })
      );

      conv.participants = (members.members as string[]) || [];
    } catch (err) {
      logger.warn(`Failed to get members for ${conv.id}: ${err}`);
      conv.participants = [];
    }

    if ((i + 1) % 50 === 0) {
      logger.debug(`  Resolved participants for ${i + 1}/${conversations.length} conversations`);
    }
  }

  // Filter out bot DMs if requested
  if (options.skipBotDms) {
    const before = conversations.length;
    const botConversations = new Set<string>();

    for (const conv of conversations) {
      if (conv.type === "im" && conv.participants.length <= 2) {
        // For 1:1 IMs, check if the other user is a bot
        // We'll need to check user info - for now, mark conversations
        // where we detect Slackbot or common bot patterns
        for (const userId of conv.participants) {
          if (userId === "USLACKBOT") {
            botConversations.add(conv.id);
          }
        }
      }
    }

    const filtered = conversations.filter((c) => !botConversations.has(c.id));
    const removed = before - filtered.length;
    if (removed > 0) {
      logger.info(`Filtered out ${removed} bot DMs`);
    }
    return filtered;
  }

  return conversations;
}

export async function detectBotUsers(
  client: SlackClient,
  userIds: string[]
): Promise<Set<string>> {
  const bots = new Set<string>();

  for (const userId of userIds) {
    if (userId === "USLACKBOT") {
      bots.add(userId);
      continue;
    }

    try {
      const result = await client.limiter.schedule(() =>
        client.web.users.info({ user: userId })
      );
      if (result.user?.is_bot) {
        bots.add(userId);
      }
    } catch {
      // Can't determine, assume not a bot
    }
  }

  return bots;
}
