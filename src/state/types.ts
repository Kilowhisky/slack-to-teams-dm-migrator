export type DestinationMode = "chat" | "channel" | "auto";

export type SlackConversationType = "im" | "mpim";

export interface SlackDMConversation {
  id: string;
  type: SlackConversationType;
  participants: string[];
  name?: string;
  created: number;
}

export interface DMParticipantMapping {
  slackUserId: string;
  aadUserId?: string;
  displayName: string;
}

export interface DMMigrationConfig {
  mode: DestinationMode;
  slackConversationIds?: string[];
  teamsTeamId?: string;
  oldest?: string;
  latest?: string;
}

export interface MessageRecord {
  teamsMessageId: string;
  migratedAt: string;
}

export interface FileRecord {
  sharePointUrl: string;
  sharePointItemId: string;
  migratedAt: string;
}

export interface ErrorRecord {
  slackTs: string;
  error: string;
  timestamp: string;
  retryable: boolean;
}

export interface ConversationMigrationRecord {
  slackConversationId: string;
  type: SlackConversationType;
  destinationMode: "chat" | "channel";
  teamsChatId?: string;
  teamsTeamId?: string;
  teamsChannelId?: string;
  participants: DMParticipantMapping[];
  migrationModeActive: boolean;
  status: "pending" | "in_progress" | "completed" | "failed" | "skipped";
  messages: Record<string, MessageRecord>;
  files: Record<string, FileRecord>;
  errors: ErrorRecord[];
  stats: ConversationStats;
}

export interface ConversationStats {
  totalMessages: number;
  migratedMessages: number;
  skippedMessages: number;
  failedMessages: number;
  filesUploaded: number;
}

export interface DMMigrationStats {
  totalConversations: number;
  completedConversations: number;
  failedConversations: number;
  skippedConversations: number;
  totalMessages: number;
  migratedMessages: number;
  skippedMessages: number;
  failedMessages: number;
  filesUploaded: number;
  startedAt: string;
  lastUpdatedAt: string;
}

export interface DMMigrationState {
  version: 1;
  config: DMMigrationConfig;
  status: "in_progress" | "completed" | "failed";
  conversations: Record<string, ConversationMigrationRecord>;
  stats: DMMigrationStats;
}

export interface NormalizedSlackMessage {
  ts: string;
  threadTs?: string;
  user: string;
  text: string;
  subtype?: string;
  files?: SlackFile[];
  reactions?: SlackReaction[];
  replyCount?: number;
  isThreadParent: boolean;
  botId?: string;
}

export interface SlackFile {
  id: string;
  name: string;
  urlPrivate: string;
  mimetype: string;
  size: number;
}

export interface SlackReaction {
  name: string;
  count: number;
  users: string[];
}

export interface TeamsMessagePayload {
  createdDateTime?: string;
  from?: {
    user: {
      id?: string;
      displayName: string;
      userIdentityType: string;
    };
  };
  body: {
    contentType: "html";
    content: string;
  };
  attachments?: TeamsAttachment[];
}

export interface TeamsAttachment {
  id: string;
  contentType: string;
  contentUrl: string;
  name: string;
}
