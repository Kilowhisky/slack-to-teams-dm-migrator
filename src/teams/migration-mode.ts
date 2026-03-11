import { TeamsClient } from "./client";
import { logger } from "../utils/logger";
import { withRetry } from "../utils/retry";

export async function startChannelMigration(
  client: TeamsClient,
  teamId: string,
  channelId: string
): Promise<void> {
  logger.info("Starting migration mode on Teams channel (channel will be locked)...");

  await withRetry(async () => {
    await client.graph
      .api(`/teams/${teamId}/channels/${channelId}/startMigration`)
      .post({});
  });

  logger.info("Migration mode active. Channel is now locked for message import.");
}

export async function completeChannelMigration(
  client: TeamsClient,
  teamId: string,
  channelId: string
): Promise<void> {
  logger.info("Completing migration (unlocking channel)...");

  await withRetry(async () => {
    await client.graph
      .api(`/teams/${teamId}/channels/${channelId}/completeMigration`)
      .post({});
  });

  logger.info("Migration completed. Channel is now unlocked.");
}

export async function createMigrationChannel(
  client: TeamsClient,
  teamId: string,
  displayName: string,
  createdDateTime: string
): Promise<string> {
  logger.info(`Creating migration channel: ${displayName}...`);

  const result = await withRetry(async () => {
    return await client.graph.api(`/teams/${teamId}/channels`).post({
      displayName,
      membershipType: "private",
      channelCreationMode: "migration",
      createdDateTime,
    });
  });

  logger.info(`Created channel: ${result.id}`);
  return result.id;
}
