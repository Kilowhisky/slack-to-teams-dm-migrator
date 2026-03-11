import * as fs from "fs/promises";
import { SlackClient } from "./slack/client";
import { SlackUserResolver } from "./slack/users";
import { fetchDMConversations } from "./slack/conversations";
import { fetchConversationMessages } from "./slack/messages";
import { TeamsClient } from "./teams/client";
import { migrateDMAsChat } from "./modes/chat-mode";
import { migrateDMAsChannel } from "./modes/channel-mode";
import { StateManager } from "./state/state-manager";
import { logger } from "./utils/logger";
import type {
  DestinationMode,
  SlackDMConversation,
  DMMigrationConfig,
  DMParticipantMapping,
} from "./state/types";
import type { UserMapping } from "./transform/message-formatter";

export interface MigratorOptions {
  slackToken: string;
  teamsTenantId: string;
  teamsClientId: string;
  teamsClientSecret: string;
  mode: DestinationMode;
  teamsTeamId?: string;
  conversationIds?: string[];
  conversationTypes: "im" | "mpim" | "both";
  skipBotDms: boolean;
  oldest?: string;
  latest?: string;
  stateFile: string;
  userMapFile?: string;
  dryRun: boolean;
  concurrency?: number;
}

function parseTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return value;

  const date = new Date(value);
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid date: ${value}. Use ISO 8601 format or Unix timestamp.`);
  }
  return String(date.getTime() / 1000);
}

async function loadUserMap(filePath?: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!filePath) return map;

  try {
    const data = await fs.readFile(filePath, "utf-8");
    const json = JSON.parse(data) as Record<string, string>;
    for (const [slackId, aadId] of Object.entries(json)) {
      map.set(slackId, aadId);
    }
    logger.info(`Loaded user mapping: ${map.size} users`);
  } catch (err) {
    logger.warn(`Failed to load user map file: ${err}`);
  }
  return map;
}

function canUseChatMode(
  conversation: SlackDMConversation,
  aadIds: Map<string, string>
): boolean {
  const mappedCount = conversation.participants.filter((p) => aadIds.has(p)).length;

  if (conversation.type === "im") {
    // Need both sides for a 1:1 chat
    return mappedCount >= 2;
  }
  // Group chat needs at least 2 mapped participants
  return mappedCount >= 2;
}

function buildParticipantMappings(
  participants: string[],
  aadIds: Map<string, string>,
  displayNames: Map<string, string>
): DMParticipantMapping[] {
  return participants.map((slackUserId) => ({
    slackUserId,
    aadUserId: aadIds.get(slackUserId),
    displayName: displayNames.get(slackUserId) ?? slackUserId,
  }));
}

export async function runMigration(options: MigratorOptions): Promise<void> {
  // Phase 1: Initialize
  logger.info("=== Phase 1: Initializing ===");

  const slackClient = new SlackClient({ token: options.slackToken });
  const concurrency = Math.min(Math.max(options.concurrency ?? 1, 1), 5);
  const teamsClient = new TeamsClient({
    tenantId: options.teamsTenantId,
    clientId: options.teamsClientId,
    clientSecret: options.teamsClientSecret,
    concurrency,
  });

  const slackTeam = await slackClient.testAuth();
  logger.info(`Connected to Slack workspace: ${slackTeam}`);

  await teamsClient.testConnection();
  logger.info("Connected to Microsoft Graph API");

  // Validate mode requirements
  if ((options.mode === "channel" || options.mode === "auto") && !options.teamsTeamId) {
    if (options.mode === "channel") {
      throw new Error("--teams-team-id is required for channel mode");
    }
    // Auto mode without team ID will only use chat mode
    logger.warn("No --teams-team-id provided. Auto mode will only use chat mode (no channel fallback).");
  }

  const config: DMMigrationConfig = {
    mode: options.mode,
    slackConversationIds: options.conversationIds,
    teamsTeamId: options.teamsTeamId,
    oldest: options.oldest,
    latest: options.latest,
  };

  const stateManager = new StateManager(options.stateFile);
  await stateManager.load(config);
  stateManager.startPeriodicFlush();

  // Register shutdown handlers
  const shutdown = async () => {
    logger.info("\nShutting down gracefully...");
    await stateManager.close();
    process.exit(130);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  try {
    // Phase 2: Discover DMs
    logger.info("\n=== Phase 2: Discovering DM Conversations ===");

    const slackTypes = options.conversationTypes === "both" ? "im,mpim" : options.conversationTypes;
    let conversations = await fetchDMConversations(slackClient, {
      types: slackTypes as "im" | "mpim" | "im,mpim",
      skipBotDms: options.skipBotDms,
    });

    // Filter by specific IDs if provided
    if (options.conversationIds && options.conversationIds.length > 0) {
      const ids = new Set(options.conversationIds);
      conversations = conversations.filter((c) => ids.has(c.id));
      logger.info(`Filtered to ${conversations.length} specified conversations`);
    }

    // Filter out self-DMs
    conversations = conversations.filter((c) => {
      if (c.type === "im" && c.participants.length <= 1) {
        logger.warn(`Skipping self-DM: ${c.id}`);
        return false;
      }
      return true;
    });

    if (conversations.length === 0) {
      logger.info("No DM conversations found to migrate.");
      await stateManager.close();
      return;
    }

    stateManager.updateTotalConversations(conversations.length);

    // Resolve all user info
    const allUserIds = new Set<string>();
    for (const conv of conversations) {
      for (const uid of conv.participants) {
        allUserIds.add(uid);
      }
    }

    const userResolver = new SlackUserResolver(slackClient);
    const displayNames = await userResolver.resolveAll([...allUserIds]);
    const aadIds = await loadUserMap(options.userMapFile);

    const userMapping: UserMapping = { aadIds, displayNames };

    logger.info(
      `Resolved ${displayNames.size} users (${aadIds.size} with AAD mappings)`
    );

    // Phase 3: Fetch & Migrate each conversation
    logger.info("\n=== Phase 3: Fetching Messages & Migrating ===");

    const oldest = parseTimestamp(options.oldest);
    const latest = parseTimestamp(options.latest);

    for (let i = 0; i < conversations.length; i++) {
      const conv = conversations[i];
      const participantNames = conv.participants
        .map((uid) => displayNames.get(uid) ?? uid)
        .join(", ");

      logger.info(
        `\n[${i + 1}/${conversations.length}] ${conv.type} ${conv.id}: ${participantNames}`
      );

      // Skip if already completed
      const existing = stateManager.getConversation(conv.id);
      if (existing?.status === "completed") {
        logger.info("  Already completed, skipping.");
        continue;
      }

      // Fetch messages
      const messages = await fetchConversationMessages(slackClient, {
        channel: conv.id,
        oldest,
        latest,
      });

      // Determine destination mode for this conversation
      const participants = buildParticipantMappings(
        conv.participants,
        aadIds,
        displayNames
      );

      let destMode: "chat" | "channel";

      if (options.mode === "chat") {
        destMode = "chat";
      } else if (options.mode === "channel") {
        destMode = "channel";
      } else {
        // Auto mode
        destMode = canUseChatMode(conv, aadIds) ? "chat" : "channel";
        if (destMode === "channel" && !options.teamsTeamId) {
          logger.warn(
            `  Cannot use channel fallback (no --teams-team-id). ` +
              `Attempting chat mode despite incomplete AAD mappings.`
          );
          destMode = "chat";
        }
      }

      logger.info(`  Mode: ${destMode}`);

      try {
        if (destMode === "chat") {
          await migrateDMAsChat(
            conv,
            messages,
            participants,
            teamsClient,
            stateManager,
            {
              slackToken: options.slackToken,
              dryRun: options.dryRun,
              userMapping,
            }
          );
        } else {
          await migrateDMAsChannel(
            conv,
            messages,
            participants,
            teamsClient,
            stateManager,
            {
              slackToken: options.slackToken,
              teamsTeamId: options.teamsTeamId!,
              dryRun: options.dryRun,
              userMapping,
            }
          );
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        logger.error(`  Conversation failed: ${errMsg}`);
        stateManager.setConversationStatus(conv.id, "failed");
      }
    }

    // Phase 4: Report
    logger.info("\n=== Phase 4: Migration Summary ===");
    const stats = stateManager.getStats();
    logger.info(`  Total conversations:    ${stats.totalConversations}`);
    logger.info(`  Completed:              ${stats.completedConversations}`);
    logger.info(`  Failed:                 ${stats.failedConversations}`);
    logger.info(`  Skipped:                ${stats.skippedConversations}`);
    logger.info(`  Total messages:         ${stats.totalMessages}`);
    logger.info(`  Messages migrated:      ${stats.migratedMessages}`);
    logger.info(`  Messages skipped:       ${stats.skippedMessages}`);
    logger.info(`  Messages failed:        ${stats.failedMessages}`);
    logger.info(`  Files uploaded:         ${stats.filesUploaded}`);

    const errors = stateManager.getErrors();
    if (errors.length > 0) {
      logger.warn(`\n  Errors (${errors.length}):`);
      for (const err of errors.slice(0, 10)) {
        logger.warn(`    ${err.conversationId} / ${err.slackTs}: ${err.error}`);
      }
      if (errors.length > 10) {
        logger.warn(`    ... and ${errors.length - 10} more (see state file)`);
      }
    }

    stateManager.setStatus(stats.failedConversations > 0 ? "failed" : "completed");
    await stateManager.close();

    if (stats.failedMessages > 0 || stats.failedConversations > 0) {
      process.exitCode = 1;
    }
  } catch (err) {
    stateManager.setStatus("failed");
    await stateManager.close();
    throw err;
  }
}
