import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { migrateDMAsChannel } from "../../src/modes/channel-mode";
import { StateManager } from "../../src/state/state-manager";
import type { UserMapping } from "../../src/transform/message-formatter";
import {
  SLACK_USERS,
  makeConversation,
  makeGroupConversation,
  makeMessages,
  makeParticipants,
} from "./fixtures";

vi.mock("../../src/teams/migration-mode", () => ({
  createMigrationChannel: vi.fn().mockResolvedValue("channel-789"),
  startChannelMigration: vi.fn().mockResolvedValue(undefined),
  completeChannelMigration: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../src/teams/poster", () => ({
  postChannelMigrationMessage: vi.fn().mockImplementation(async () => ({
    id: `teams-msg-${Math.random().toString(36).slice(2)}`,
  })),
}));

vi.mock("../../src/teams/files", () => ({
  uploadFileToChannel: vi.fn().mockResolvedValue({
    id: "sp-item-1",
    webUrl: "https://sp.com/file",
    name: "file.pdf",
  }),
}));

vi.mock("../../src/slack/files", () => ({
  downloadSlackFile: vi.fn().mockResolvedValue("/tmp/file.pdf"),
}));

import {
  createMigrationChannel,
  startChannelMigration,
  completeChannelMigration,
} from "../../src/teams/migration-mode";
import { postChannelMigrationMessage } from "../../src/teams/poster";

let tmpDir: string;
let stateFile: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dm-channel-test-"));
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

const TEAM_ID = "team-id-001";

describe("Channel Mode Migration", () => {
  it("migrates a DM as a private archive channel", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeConversation();
    const messages = makeMessages(4);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChannel(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(createMigrationChannel).toHaveBeenCalledOnce();
    expect(startChannelMigration).toHaveBeenCalledOnce();
    expect(postChannelMigrationMessage).toHaveBeenCalledTimes(4);
    expect(completeChannelMigration).toHaveBeenCalledOnce();

    const convState = sm.getConversation(conv.id)!;
    expect(convState.status).toBe("completed");
    expect(convState.teamsTeamId).toBe(TEAM_ID);
    expect(convState.teamsChannelId).toBe("channel-789");
    expect(convState.stats.migratedMessages).toBe(4);

    await sm.close();
  });

  it("creates channel with sanitized name from participants", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeGroupConversation();
    const messages = makeMessages(1);
    const participants = makeParticipants([
      SLACK_USERS.alice,
      SLACK_USERS.bob,
      SLACK_USERS.charlie,
    ]);

    await migrateDMAsChannel(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    const call = vi.mocked(createMigrationChannel).mock.calls[0];
    const channelName = call[2]; // 3rd arg is channel name
    expect(channelName).toMatch(/^dm-/);
    expect(channelName).toContain("alice");
    expect(channelName).toContain("bob");
    expect(channelName.length).toBeLessThanOrEqual(50);

    await sm.close();
  });

  it("skips conversations with no messages", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeConversation();
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChannel(conv, [], participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(sm.getConversation(conv.id)!.status).toBe("skipped");
    expect(createMigrationChannel).not.toHaveBeenCalled();

    await sm.close();
  });

  it("handles dry run without posting", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChannel(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: true,
      userMapping: makeUserMapping(),
    });

    expect(createMigrationChannel).toHaveBeenCalledOnce();
    expect(startChannelMigration).not.toHaveBeenCalled();
    expect(postChannelMigrationMessage).not.toHaveBeenCalled();
    expect(sm.getConversation(conv.id)!.status).toBe("completed");

    await sm.close();
  });

  it("resumes from previous state", async () => {
    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    // Simulate previous partial migration
    sm.initConversation(conv.id, "im", "channel", participants);
    sm.setConversationTeamsChannel(conv.id, TEAM_ID, "channel-789");
    sm.setConversationMigrationModeActive(conv.id, true);
    sm.recordMessage(conv.id, messages[0].ts, "existing-teams-msg");
    await sm.flush();

    await migrateDMAsChannel(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    expect(postChannelMigrationMessage).toHaveBeenCalledTimes(2);
    expect(createMigrationChannel).not.toHaveBeenCalled();
    expect(startChannelMigration).not.toHaveBeenCalled();

    await sm.close();
  });

  it("records errors for failed message posts", async () => {
    vi.mocked(postChannelMigrationMessage)
      .mockResolvedValueOnce({ id: "ok-1" })
      .mockRejectedValueOnce(new Error("Throttled"))
      .mockResolvedValueOnce({ id: "ok-3" });

    const sm = new StateManager(stateFile);
    await sm.load({ mode: "channel" });

    const conv = makeConversation();
    const messages = makeMessages(3);
    const participants = makeParticipants([SLACK_USERS.alice, SLACK_USERS.bob]);

    await migrateDMAsChannel(conv, messages, participants, makeMockTeamsClient(), sm, {
      slackToken: "xoxb-test",
      teamsTeamId: TEAM_ID,
      dryRun: false,
      userMapping: makeUserMapping(),
    });

    const state = sm.getConversation(conv.id)!;
    expect(state.status).toBe("failed");
    expect(state.stats.migratedMessages).toBe(2);
    expect(state.stats.failedMessages).toBe(1);
    expect(state.errors[0].error).toBe("Throttled");

    await sm.close();
  });
});
