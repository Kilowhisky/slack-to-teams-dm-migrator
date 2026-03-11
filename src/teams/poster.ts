import { TeamsClient } from "./client";
import { logger } from "../utils/logger";
import { withRetry } from "../utils/retry";
import type { TeamsMessagePayload } from "../state/types";

export interface PostMessageResult {
  id: string;
}

export async function postChatMessage(
  client: TeamsClient,
  chatId: string,
  payload: TeamsMessagePayload
): Promise<PostMessageResult> {
  const result = await client.limiter.schedule(() =>
    withRetry(async () => {
      const response = await client.graph
        .api(`/chats/${chatId}/messages`)
        .post(payload);
      return response;
    })
  );

  logger.debug(`Posted chat message, Teams ID: ${result.id}`);
  return { id: result.id };
}

export async function postChannelMigrationMessage(
  client: TeamsClient,
  teamId: string,
  channelId: string,
  payload: TeamsMessagePayload
): Promise<PostMessageResult> {
  const result = await client.limiter.schedule(() =>
    withRetry(async () => {
      const response = await client.graph
        .api(`/teams/${teamId}/channels/${channelId}/messages`)
        .post(payload);
      return response;
    })
  );

  logger.debug(`Posted channel message, Teams ID: ${result.id}`);
  return { id: result.id };
}
