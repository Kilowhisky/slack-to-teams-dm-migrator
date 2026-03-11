export type DestinationMode = "chat" | "channel" | "auto";

export interface ChatModeConfig {
  mode: "chat";
}

export interface ChannelModeConfig {
  mode: "channel";
  teamsTeamId: string;
}

export type ModeConfig = ChatModeConfig | ChannelModeConfig;
