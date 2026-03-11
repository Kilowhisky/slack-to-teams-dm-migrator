import * as path from "path";
import * as os from "os";
import { TeamsClient } from "../teams/client";
import { findOrCreateOneOnOneChat, createGroupChat } from "../teams/chat";
import { startChatMigration, completeChatMigration } from "../teams/chat-migration";
import { postChatMessage } from "../teams/poster";
import { uploadFileToChat } from "../teams/files";
import { downloadSlackFile } from "../slack/files";
import {
  formatMessageForMigration,
  type UserMapping,
} from "../transform/message-formatter";
import { StateManager } from "../state/state-manager";
import { logger } from "../utils/logger";
import { Progress } from "../utils/progress";
import type {
  SlackDMConversation,
  NormalizedSlackMessage,
  DMParticipantMapping,
} from "../state/types";

export interface ChatModeOptions {
  slackToken: string;
  dryRun: boolean;
  userMapping: UserMapping;
}

function getEarliestTimestamp(messages: NormalizedSlackMessage[]): string {
  if (messages.length === 0) return new Date().toISOString();
  const earliest = messages[0];
  return new Date(parseFloat(earliest.ts) * 1000).toISOString();
}

export async function migrateDMAsChat(
  conversation: SlackDMConversation,
  messages: NormalizedSlackMessage[],
  participants: DMParticipantMapping[],
  teamsClient: TeamsClient,
  stateManager: StateManager,
  options: ChatModeOptions
): Promise<void> {
  const convId = conversation.id;

  // Initialize conversation in state
  stateManager.initConversation(convId, conversation.type, "chat", participants);
  stateManager.updateConversationTotals(convId, messages.length);

  if (messages.length === 0) {
    logger.info(`  Skipping ${convId}: no messages`);
    stateManager.setConversationStatus(convId, "skipped");
    return;
  }

  stateManager.setConversationStatus(convId, "in_progress");

  // Find or create the Teams chat
  const mappedParticipants = participants.filter((p) => p.aadUserId);
  let chatId = stateManager.getConversation(convId)?.teamsChatId;

  if (!chatId) {
    if (conversation.type === "im" && mappedParticipants.length === 2) {
      const result = await findOrCreateOneOnOneChat(
        teamsClient,
        mappedParticipants[0].aadUserId!,
        mappedParticipants[1].aadUserId!
      );
      chatId = result.chatId;
    } else if (conversation.type === "im" && mappedParticipants.length === 1) {
      // Only one side is mapped — can't create a 1:1 chat, need at least the other user
      // This shouldn't happen in chat mode (auto mode would route to channel mode)
      logger.warn(`  ${convId}: Only one participant mapped, cannot create 1:1 chat`);
      stateManager.setConversationStatus(convId, "failed");
      return;
    } else {
      // Group chat
      const aadIds = mappedParticipants.map((p) => p.aadUserId!);
      const participantNames = participants.map((p) => p.displayName);
      const topic = `Slack DM: ${participantNames.join(", ")}`;
      const result = await createGroupChat(teamsClient, aadIds, topic);
      chatId = result.chatId;
    }

    stateManager.setConversationTeamsChatId(convId, chatId);
    await stateManager.flush();
  }

  if (options.dryRun) {
    logger.info(`  [DRY RUN] Would post ${messages.length} messages to chat ${chatId}`);
    stateManager.setConversationStatus(convId, "completed");
    return;
  }

  // Start migration mode on the chat
  if (!stateManager.isConversationMigrationModeActive(convId)) {
    const earliestTs = getEarliestTimestamp(messages);
    await startChatMigration(teamsClient, chatId, earliestTs);
    stateManager.setConversationMigrationModeActive(convId, true);
    await stateManager.flush();
  }

  // Post messages
  const progress = new Progress(`  ${convId}`, messages.length);
  const tmpDir = path.join(os.tmpdir(), "slack-teams-dm-files");

  for (const msg of messages) {
    if (stateManager.isMessageMigrated(convId, msg.ts)) {
      stateManager.recordSkippedMessage(convId);
      progress.increment();
      continue;
    }

    try {
      // Upload files
      const uploadedFiles = new Map<string, { url: string; name: string }>();
      if (msg.files) {
        for (const file of msg.files) {
          const existing = stateManager.isFileMigrated(convId, file.id);
          if (existing) {
            uploadedFiles.set(file.id, { url: existing.sharePointUrl, name: file.name });
            continue;
          }
          try {
            const localPath = await downloadSlackFile(file, options.slackToken, tmpDir);
            const uploaded = await uploadFileToChat(teamsClient, chatId, localPath, file.name);
            stateManager.recordFile(convId, file.id, uploaded.webUrl, uploaded.id);
            uploadedFiles.set(file.id, { url: uploaded.webUrl, name: uploaded.name });
          } catch (err) {
            logger.warn(`  Failed to upload file ${file.name}: ${err}`);
          }
        }
      }

      const payload = formatMessageForMigration(msg, {
        userMapping: options.userMapping,
        uploadedFiles,
      });

      const result = await postChatMessage(teamsClient, chatId, payload);
      stateManager.recordMessage(convId, msg.ts, result.id);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`  Failed to post message ${msg.ts}: ${errMsg}`);
      stateManager.recordError(convId, msg.ts, errMsg, true);
    }

    progress.increment();
  }
  progress.done();

  // Complete migration mode
  try {
    await completeChatMigration(teamsClient, chatId);
    stateManager.setConversationMigrationModeActive(convId, false);
  } catch (err) {
    logger.warn(`  Failed to complete migration mode for chat: ${err}`);
  }

  const stats = stateManager.getConversationStats(convId);
  if (stats && stats.failedMessages > 0) {
    stateManager.setConversationStatus(convId, "failed");
  } else {
    stateManager.setConversationStatus(convId, "completed");
  }
}
