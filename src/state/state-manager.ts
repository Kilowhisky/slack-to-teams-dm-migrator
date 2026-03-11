import * as fs from "fs/promises";
import * as path from "path";
import { logger } from "../utils/logger";
import type {
  DMMigrationConfig,
  DMMigrationState,
  DMMigrationStats,
  ConversationMigrationRecord,
  ConversationStats,
  DMParticipantMapping,
  FileRecord,
  SlackConversationType,
} from "./types";

export class StateManager {
  private state!: DMMigrationState;
  private filePath: string;
  private dirty = false;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private pendingOps = 0;
  private readonly FLUSH_EVERY_N_OPS = 10;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  async load(config: DMMigrationConfig): Promise<void> {
    try {
      const data = await fs.readFile(this.filePath, "utf-8");
      this.state = JSON.parse(data) as DMMigrationState;

      if (this.state.version !== 1) {
        throw new Error(`Unsupported state file version: ${this.state.version}`);
      }

      this.validateConfig(config);
      logger.info(`Loaded existing state file: ${this.filePath}`);

      const completed = Object.values(this.state.conversations).filter(
        (c) => c.status === "completed"
      ).length;
      const total = Object.keys(this.state.conversations).length;
      logger.info(`  Previously processed: ${completed}/${total} conversations`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.state = this.createEmptyState(config);
        this.dirty = true;
        logger.info(`Created new state file: ${this.filePath}`);
      } else {
        throw err;
      }
    }
  }

  private validateConfig(config: DMMigrationConfig): void {
    const s = this.state.config;
    if (s.mode !== config.mode) {
      throw new Error(
        `State file mode (${s.mode}) doesn't match CLI arg (${config.mode}). ` +
          `Use a different --state-file or delete the existing one.`
      );
    }
  }

  private createEmptyState(config: DMMigrationConfig): DMMigrationState {
    return {
      version: 1,
      config,
      status: "in_progress",
      conversations: {},
      stats: {
        totalConversations: 0,
        completedConversations: 0,
        failedConversations: 0,
        skippedConversations: 0,
        totalMessages: 0,
        migratedMessages: 0,
        skippedMessages: 0,
        failedMessages: 0,
        filesUploaded: 0,
        startedAt: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
      },
    };
  }

  // --- Conversation-level operations ---

  getConversation(conversationId: string): ConversationMigrationRecord | undefined {
    return this.state.conversations[conversationId];
  }

  initConversation(
    conversationId: string,
    type: SlackConversationType,
    destinationMode: "chat" | "channel",
    participants: DMParticipantMapping[]
  ): ConversationMigrationRecord {
    if (this.state.conversations[conversationId]) {
      return this.state.conversations[conversationId];
    }

    const record: ConversationMigrationRecord = {
      slackConversationId: conversationId,
      type,
      destinationMode,
      participants,
      migrationModeActive: false,
      status: "pending",
      messages: {},
      files: {},
      errors: [],
      stats: {
        totalMessages: 0,
        migratedMessages: 0,
        skippedMessages: 0,
        failedMessages: 0,
        filesUploaded: 0,
      },
    };

    this.state.conversations[conversationId] = record;
    this.markDirty();
    return record;
  }

  setConversationStatus(
    conversationId: string,
    status: ConversationMigrationRecord["status"]
  ): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.status = status;

    if (status === "completed") this.state.stats.completedConversations++;
    if (status === "failed") this.state.stats.failedConversations++;
    if (status === "skipped") this.state.stats.skippedConversations++;

    this.markDirty();
  }

  setConversationTeamsChatId(conversationId: string, chatId: string): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.teamsChatId = chatId;
    this.markDirty();
  }

  setConversationTeamsChannel(
    conversationId: string,
    teamId: string,
    channelId: string
  ): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.teamsTeamId = teamId;
    conv.teamsChannelId = channelId;
    this.markDirty();
  }

  setConversationMigrationModeActive(conversationId: string, active: boolean): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.migrationModeActive = active;
    this.markDirty();
  }

  isConversationMigrationModeActive(conversationId: string): boolean {
    return this.state.conversations[conversationId]?.migrationModeActive ?? false;
  }

  // --- Message-level operations ---

  isMessageMigrated(conversationId: string, slackTs: string): boolean {
    return slackTs in (this.state.conversations[conversationId]?.messages ?? {});
  }

  isFileMigrated(conversationId: string, slackFileId: string): FileRecord | undefined {
    return this.state.conversations[conversationId]?.files[slackFileId];
  }

  recordMessage(conversationId: string, slackTs: string, teamsMessageId: string): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;

    conv.messages[slackTs] = {
      teamsMessageId,
      migratedAt: new Date().toISOString(),
    };
    conv.stats.migratedMessages++;
    this.state.stats.migratedMessages++;
    this.markDirty();
  }

  recordFile(
    conversationId: string,
    slackFileId: string,
    sharePointUrl: string,
    sharePointItemId: string
  ): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;

    conv.files[slackFileId] = {
      sharePointUrl,
      sharePointItemId,
      migratedAt: new Date().toISOString(),
    };
    conv.stats.filesUploaded++;
    this.state.stats.filesUploaded++;
    this.markDirty();
  }

  recordError(conversationId: string, slackTs: string, error: string, retryable: boolean): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;

    conv.errors.push({
      slackTs,
      error,
      timestamp: new Date().toISOString(),
      retryable,
    });
    conv.stats.failedMessages++;
    this.state.stats.failedMessages++;
    this.markDirty();
  }

  recordSkippedMessage(conversationId: string): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.stats.skippedMessages++;
    this.state.stats.skippedMessages++;
  }

  updateConversationTotals(conversationId: string, totalMessages: number): void {
    const conv = this.state.conversations[conversationId];
    if (!conv) return;
    conv.stats.totalMessages = totalMessages;
    this.state.stats.totalMessages += totalMessages;
    this.markDirty();
  }

  updateTotalConversations(total: number): void {
    this.state.stats.totalConversations = total;
    this.markDirty();
  }

  // --- Global operations ---

  setStatus(status: DMMigrationState["status"]): void {
    this.state.status = status;
    this.markDirty();
  }

  getStats(): DMMigrationStats {
    return { ...this.state.stats };
  }

  getConversationStats(conversationId: string): ConversationStats | undefined {
    return this.state.conversations[conversationId]
      ? { ...this.state.conversations[conversationId].stats }
      : undefined;
  }

  getAllConversations(): ConversationMigrationRecord[] {
    return Object.values(this.state.conversations);
  }

  getErrors(): Array<{ conversationId: string; slackTs: string; error: string; retryable: boolean }> {
    const allErrors: Array<{ conversationId: string; slackTs: string; error: string; retryable: boolean }> = [];
    for (const [convId, conv] of Object.entries(this.state.conversations)) {
      for (const err of conv.errors) {
        allErrors.push({
          conversationId: convId,
          slackTs: err.slackTs,
          error: err.error,
          retryable: err.retryable,
        });
      }
    }
    return allErrors;
  }

  getState(): DMMigrationState {
    return this.state;
  }

  // --- Persistence ---

  private markDirty(): void {
    this.dirty = true;
    this.state.stats.lastUpdatedAt = new Date().toISOString();
    this.pendingOps++;
    if (this.pendingOps >= this.FLUSH_EVERY_N_OPS) {
      this.flush().catch((err) => logger.error("Failed to flush state", err));
    }
  }

  startPeriodicFlush(intervalMs = 5000): void {
    this.flushTimer = setInterval(() => {
      if (this.dirty) {
        this.flush().catch((err) => logger.error("Failed periodic flush", err));
      }
    }, intervalMs);
  }

  async flush(): Promise<void> {
    if (!this.dirty) return;

    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });

    const tmpPath = `${this.filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(this.state, null, 2), "utf-8");
    await fs.rename(tmpPath, this.filePath);

    this.dirty = false;
    this.pendingOps = 0;
    logger.debug("State file flushed to disk");
  }

  async close(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }
}
