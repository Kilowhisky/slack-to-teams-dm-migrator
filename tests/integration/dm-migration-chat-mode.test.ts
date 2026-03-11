import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { migrateDMAsChat } from "../../src/modes/chat-mode";
import { StateManager } from "../../src/state/state-manager";
import type { UserMapping } from "../../src/transform/message-formatter";
import {
  SLACK_USERS,
  makeConversation,
  makeGroupConversation,
  makeMessages,
  makeParticipants,
} from "./fixtures";

// Mock all Teams API modules
vi.mock("../../src/teams/chat", () => ({
  findOrCreateOneOnOneChat: vi.fn().mockResolvedValue({ chatId: "chat-123" }),
  createGroupChat: vi.fn().mockResolvedValue({ chatId: "group-chat-456" }),
}));

vi.mock("../../src/teams/chat-migration", () => ({
  startChatMigration: vi.fn().mockResolvedValue(undefined),
  completeChatMigration: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../src/teams/poster", () => ({
  postChatMessage: vi.fn().mockImplementation(async () => ({
    id: `teams-msg-${Math.random().toString(36).slice(2)}`,
  })),
}));

vi.mock("../../src/teams/files", () => ({
  uploadFileToChat: vi.fn().mockResolvedValue({
    id: "sp-item-1",
    webUrl: "https://sp.com/file",
    name: "file.pdf",
  }),
}));

vi.mock("../../src/slack/files", () => ({
  downloadSlackFile: vi.fn().mockResolvedValue("/tmp/file.pdf"),
}));

import { findOrCreateOneOnOneChat, createGroupChat } from "../../src/teams/chat";
import { startChatMigration, completeChatMigration } from "../../src/teams/chat-migration";
import { postChatMessage } from "../../src/teams/poster";

let tmpDir: string;
let stateFile: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dm-chat-test-"));
  stateFile = path.join(tmpDir, "state.json");
  vi.clearAllMocks();
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function makeUserMapping(): UserMapping {
  return {
    aadIds: new Map([
      [SLACK_USERS.alice.slackId, SLACK_USERS.alice.aadId],
      [SLACK_USERS.bob.slackId, SLACK_USERS.bob.aadId],
    ]),
    displayNames: new Map([
      [SLACK_USERS.alice.slackId, SLACK_USERS.alice.displayName],
      [SLACK_USERS.bob.slackId, SLACK_USERS.bob.displayName],
      [SLACK_USERS.charlie.slackId, SLACK_USERS.charlie.displayName],
    ]),
  };
}

function makeMockTeamsClient() {
  return {
    graph: {} as never,
    limiter: { schedule: vi.fn().mockImplementation(async (fn: () => Promise<unknown>) => fn()) },
  } as never;
}

describe("Chat Mode Migration", () => {
  it("migrates a 1:1 DM conversation", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChat(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(findOrCreateOneOnOneChat).toHaveBeenCalledOnce();
    expect(startChatMigration).toHaveBeenCalledOnce();
    expect(postChatMessage).toHaveBeenCalledTimes(3);
    expect(completeChatMigration).toHaveBeenCalledOnce();

    const convState = sm.getConversation(conv.id)!;
    expect(convState.status).toBe("completed");
    expect(convState.teamsChatId).toBe("chat-123");
    expect(convState.stats.migratedMessages).toBe(3);

    await sm.close();
  });

  it("migrates a group DM conversation", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeGroupConversation();
    const messages = makeMessages(2);
    const participants = makeParticipants([
      SLACK_USERS.alice,
      SLACK_USERS.bob,
      SLACK_USERS.charlie,
    ]);

    await migrateDMAsChat(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(createGroupChat).toHaveBeenCalledOnce();
    expect(sm.getConversation(conv.id)!.status).toBe("completed");

    await sm.close();
  });

  it("skips conversations with no messages", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeConversation();
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChat(conv, [], participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(sm.getConversation(conv.id)!.status).toBe("skipped");
    expect(findOrCreateOneOnOneChat).not.toHaveBeenCalled();

    await sm.close();
  });

  it("handles dry run without posting", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeConversation();
    const messages = makeMessages(5);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChat(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: true,
      userMapping: makeUserMapping(),
    });

    expect(findOrCreateOneOnOneChat).toHaveBeenCalledOnce();
    expect(startChatMigration).not.toHaveBeenCalled();
    expect(postChatMessage).not.toHaveBeenCalled();
    expect(sm.getConversation(conv.id)!.status).toBe("completed");

    await sm.close();
  });

  it("skips already-migrated messages on resume", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    // Simulate previous partial migration
    sm.initConversation(conv.id, "im", "chat", participants);
    sm.setConversationTeamsChatId(conv.id, "chat-123");
    sm.setConversationMigrationModeActive(conv.id, true);
    sm.recordMessage(conv.id, messages[0].ts, "existing-teams-msg");
    await sm.flush();

    await migrateDMAsChat(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    // Should only post 2 new messages (1 was already migrated)
    expect(postChatMessage).toHaveBeenCalledTimes(2);
    // Should not re-create chat or re-start migration
    expect(findOrCreateOneOnOneChat).not.toHaveBeenCalled();
    expect(startChatMigration).not.toHaveBeenCalled();

    await sm.close();
  });

  it("records errors for failed message posts", async () => {
    vi.mocked(postChatMessage)
      .mockResolvedValueOnce({ id: "ok-1" })
      .mockRejectedValueOnce(new Error("API limit"))
      .mockResolvedValueOnce({ id: "ok-3" });

    const sm = new StateManager(stateFile);
    await sm.load({ mode: "auto" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChat(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    const state = sm.getConversation(conv.id)!;
    expect(state.status).toBe("failed");
    expect(state.stats.migratedMessages).toBe(2);
    expect(state.stats.failedMessages).toBe(1);
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0].error).toBe("API limit");

    await sm.close();
  });
});
