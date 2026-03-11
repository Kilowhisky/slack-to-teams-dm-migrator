import { TeamsClient } from "./client";
import { logger } from "../utils/logger";
import { withRetry } from "../utils/retry";

export interface CreateChatResult {
  chatId: string;
  isNew: boolean;
}

export async function findOrCreateOneOnOneChat(
  client: TeamsClient,
  user1AadId: string,
  user2AadId: string
): Promise<CreateChatResult> {
  // Try to find an existing 1:1 chat between these two users
  try {
    const existing = await client.limiter.schedule(() =>
      withRetry(async () => {
        const result = await client.graph
          .api(`/users/${user1AadId}/chats`)
          .filter("chatType eq 'oneOnOne'")
          .expand("members")
          .select("id,chatType,members")
          .top(50)
          .get();
        return result;
      })
    );

    if (existing.value) {
      for (const chat of existing.value) {
        const members = chat.members || [];
        const memberIds = members.map(
          (m: Record<string, unknown>) =>
            ((m as Record<string, unknown>).userId as string) || ""
        );
        if (memberIds.includes(user2AadId)) {
          logger.debug(`Found existing 1:1 chat: ${chat.id}`);
          return { chatId: chat.id, isNew: false };
        }
      }
    }
  } catch (err) {
    logger.debug(`Failed to search for existing chat, will create new: ${err}`);
  }

  // Create a new 1:1 chat
  const newChat = await client.limiter.schedule(() =>
    withRetry(async () => {
      const result = await client.graph.api("/chats").post({
        chatType: "oneOnOne",
        members: [
          {
            "@odata.type": "#microsoft.graph.aadUserConversationMember",
            roles: ["owner"],
            "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${user1AadId}')`,
          },
          {
            "@odata.type": "#microsoft.graph.aadUserConversationMember",
            roles: ["owner"],
            "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${user2AadId}')`,
          },
        ],
      });
      return result;
    })
  );

  logger.debug(`Created new 1:1 chat: ${newChat.id}`);
  return { chatId: newChat.id, isNew: true };
}

export async function createGroupChat(
  client: TeamsClient,
  participantAadIds: string[],
  topic?: string
): Promise<CreateChatResult> {
  const members = participantAadIds.map((aadId) => ({
    "@odata.type": "#microsoft.graph.aadUserConversationMember",
    roles: ["owner"],
    "user@odata.bind": `https://graph.microsoft.com/v1.0/users('${aadId}')`,
  }));

  const newChat = await client.limiter.schedule(() =>
    withRetry(async () => {
      const payload: Record<string, unknown> = {
        chatType: "group",
        members,
      };
      if (topic) {
        payload.topic = topic;
      }
      const result = await client.graph.api("/chats").post(payload);
      return result;
    })
  );

  logger.debug(`Created group chat: ${newChat.id}${topic ? ` (${topic})` : ""}`);
  return { chatId: newChat.id, isNew: true };
}

export async function updateMemberVisibility(
  client: TeamsClient,
  chatId: string,
  membershipId: string,
  visibleHistoryStartDateTime: string
): Promise<void> {
  try {
    await client.limiter.schedule(() =>
      withRetry(async () => {
        await client.graph
          .api(`/chats/${chatId}/members/${membershipId}`)
          .patch({
            visibleHistoryStartDateTime,
          });
      })
    );
    logger.debug(`Updated visibility for member ${membershipId} in chat ${chatId}`);
  } catch (err) {
    logger.warn(`Failed to update member visibility: ${err}`);
  }
}
