import type {
  SlackDMConversation,
  NormalizedSlackMessage,
  DMParticipantMapping,
} from "../../src/state/types";

export const SLACK_USERS = {
  alice: { slackId: "U001", aadId: "aad-001", displayName: "Alice Smith" },
  bob: { slackId: "U002", aadId: "aad-002", displayName: "Bob Jones" },
  charlie: { slackId: "U003", displayName: "Charlie Brown" }, // No AAD
  dana: { slackId: "U004", aadId: "aad-004", displayName: "Dana Lee" },
};

export function makeConversation(
  overrides: Partial<SlackDMConversation> = {}
): SlackDMConversation {
  return {
    id: "D001",
    type: "im",
    participants: [SLACK_USERS.alice.slackId, SLACK_USERS.bob.slackId],
    created: 1700000000,
    ...overrides,
  };
}

export function makeGroupConversation(
  overrides: Partial<SlackDMConversation> = {}
): SlackDMConversation {
  return {
    id: "G001",
    type: "mpim",
    participants: [
      SLACK_USERS.alice.slackId,
      SLACK_USERS.bob.slackId,
      SLACK_USERS.charlie.slackId,
    ],
    name: "alice-bob-charlie",
    created: 1700000000,
    ...overrides,
  };
}

export function makeParticipants(
  users: Array<(typeof SLACK_USERS)[keyof typeof SLACK_USERS]>
): DMParticipantMapping[] {
  return users.map((u) => ({
    slackUserId: u.slackId,
    aadUserId: "aadId" in u ? u.aadId : undefined,
    displayName: u.displayName,
  }));
}

export function makeMessages(count: number, userId = "U001"): NormalizedSlackMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    ts: `1700000${String(i).padStart(3, "0")}.000100`,
    user: userId,
    text: `Message ${i + 1}`,
    isThreadParent: false,
  }));
}

export function makeMessageWithFile(
  ts = "1700000000.000100"
): NormalizedSlackMessage {
  return {
    ts,
    user: "U001",
    text: "Here is a file",
    isThreadParent: false,
    files: [
      {
        id: "F001",
        name: "doc.pdf",
        urlPrivate: "https://files.slack.com/doc.pdf",
        mimetype: "application/pdf",
        size: 2048,
      },
    ],
  };
}

export function makeMessageWithReactions(
  ts = "1700000000.000200"
): NormalizedSlackMessage {
  return {
    ts,
    user: "U001",
    text: "React to this",
    isThreadParent: false,
    reactions: [
      { name: "thumbsup", count: 2, users: ["U001", "U002"] },
    ],
  };
}
