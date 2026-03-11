import * as path from "path";
import * as os from "os";
import { TeamsClient } from "../teams/client";
import {
  startChannelMigration,
  completeChannelMigration,
  createMigrationChannel,
} from "../teams/migration-mode";
import { postChannelMigrationMessage } from "../teams/poster";
import { uploadFileToChannel } from "../teams/files";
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

export interface ChannelModeOptions {
  slackToken: string;
  teamsTeamId: string;
  dryRun: boolean;
  userMapping: UserMapping;
}

function buildChannelName(participants: DMParticipantMapping[]): string {
  const names = participants
    .map((p) => p.displayName)
    .sort()
    .map((n) =>
      n
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
    );

  const joined = names.join("-");
  // Teams channel names max 50 chars
  const prefix = "dm-";
  const maxNameLen = 50 - prefix.length;
  return prefix + (joined.length > maxNameLen ? joined.substring(0, maxNameLen) : joined);
}

function getEarliestTimestamp(messages: NormalizedSlackMessage[]): string {
  if (messages.length === 0) return new Date().toISOString();
  return new Date(parseFloat(messages[0].ts) * 1000).toISOString();
}

export async function migrateDMAsChannel(
  conversation: SlackDMConversation,
  messages: NormalizedSlackMessage[],
  participants: DMParticipantMapping[],
  teamsClient: TeamsClient,
  stateManager: StateManager,
  options: ChannelModeOptions
): Promise<void> {
  const convId = conversation.id;

  stateManager.initConversation(convId, conversation.type, "channel", participants);
  stateManager.updateConversationTotals(convId, messages.length);

  if (messages.length === 0) {
    logger.info(`  Skipping ${convId}: no messages`);
    stateManager.setConversationStatus(convId, "skipped");
    return;
  }

  stateManager.setConversationStatus(convId, "in_progress");

  // Create the archive channel if not already created
  let channelId = stateManager.getConversation(convId)?.teamsChannelId;

  if (!channelId) {
    const channelName = buildChannelName(participants);
    const earliestTs = getEarliestTimestamp(messages);
    channelId = await createMigrationChannel(
      teamsClient,
      options.teamsTeamId,
      channelName,
      earliestTs
    );
    stateManager.setConversationTeamsChannel(convId, options.teamsTeamId, channelId);
    await stateManager.flush();
  }

  if (options.dryRun) {
    logger.info(`  [DRY RUN] Would post ${messages.length} messages to channel ${channelId}`);
    stateManager.setConversationStatus(convId, "completed");
    return;
  }

  // Start migration mode if not active
  if (!stateManager.isConversationMigrationModeActive(convId)) {
    await startChannelMigration(teamsClient, options.teamsTeamId, channelId);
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
            const uploaded = await uploadFileToChannel(
              teamsClient,
              options.teamsTeamId,
              channelId,
              localPath,
              file.name
            );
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

      const result = await postChannelMigrationMessage(
        teamsClient,
        options.teamsTeamId,
        channelId,
        payload
      );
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
    await completeChannelMigration(teamsClient, options.teamsTeamId, channelId);
    stateManager.setConversationMigrationModeActive(convId, false);
  } catch (err) {
    logger.warn(`  Failed to complete migration mode for channel: ${err}`);
  }

  const stats = stateManager.getConversationStats(convId);
  if (stats && stats.failedMessages > 0) {
    stateManager.setConversationStatus(convId, "failed");
  } else {
    stateManager.setConversationStatus(convId, "completed");
  }
}
