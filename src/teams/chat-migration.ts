import { TeamsClient } from "./client";
import { logger } from "../utils/logger";
import { withRetry } from "../utils/retry";

const BETA_BASE = "https://graph.microsoft.com/beta";

export async function startChatMigration(
  client: TeamsClient,
  chatId: string,
  conversationCreationDateTime: string
): Promise<void> {
  logger.info(`Starting migration mode on chat ${chatId}...`);

  await withRetry(async () => {
    await client.graph
      .api(`${BETA_BASE}/chats/${chatId}/startMigration`)
      .post({
        conversationCreationDateTime,
      });
  });

  logger.info("Chat migration mode active.");
}

export async function completeChatMigration(
  client: TeamsClient,
  chatId: string
): Promise<void> {
  logger.info(`Completing migration for chat ${chatId}...`);

  await withRetry(async () => {
    await client.graph
      .api(`${BETA_BASE}/chats/${chatId}/completeMigration`)
      .post({});
  });

  logger.info("Chat migration completed.");
}
