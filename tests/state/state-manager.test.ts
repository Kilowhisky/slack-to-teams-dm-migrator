import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";
import { StateManager } from "../../src/state/state-manager";
import type { DMMigrationConfig } from "../../src/state/types";

const defaultConfig: DMMigrationConfig = {
  mode: "auto",
  oldest: undefined,
  latest: undefined,
};

let tmpDir: string;
let stateFile: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "dm-state-test-"));
  stateFile = path.join(tmpDir, "state.json");
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("StateManager", () => {
  describe("load", () => {
    it("creates a new state file when none exists", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      await sm.close();

      const data = JSON.parse(await fs.readFile(stateFile, "utf-8"));
      expect(data.version).toBe(1);
      expect(data.config.mode).toBe("auto");
      expect(data.status).toBe("in_progress");
      expect(data.conversations).toEqual({});
    });

    it("loads an existing state file", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      sm.initConversation("C001", "im", "chat", []);
      sm.setConversationStatus("C001", "completed");
      await sm.close();

      const sm2 = new StateManager(stateFile);
      await sm2.load(defaultConfig);
      expect(sm2.getConversation("C001")?.status).toBe("completed");
      await sm2.close();
    });

    it("throws if mode doesn't match existing state", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      await sm.close();

      const sm2 = new StateManager(stateFile);
      await expect(sm2.load({ ...defaultConfig, mode: "chat" })).rejects.toThrow(
        "State file mode"
      );
    });
  });

  describe("conversation operations", () => {
    let sm: StateManager;

    beforeEach(async () => {
      sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
    });

    afterEach(async () => {
      await sm.close();
    });

    it("initializes a conversation", () => {
      const conv = sm.initConversation("C001", "im", "chat", [
        { slackUserId: "U1", aadUserId: "aad1", displayName: "Alice" },
        { slackUserId: "U2", aadUserId: "aad2", displayName: "Bob" },
      ]);

      expect(conv.slackConversationId).toBe("C001");
      expect(conv.type).toBe("im");
      expect(conv.destinationMode).toBe("chat");
      expect(conv.status).toBe("pending");
      expect(conv.participants).toHaveLength(2);
    });

    it("returns existing record on re-init", () => {
      sm.initConversation("C001", "im", "chat", []);
      sm.setConversationStatus("C001", "in_progress");

      const conv = sm.initConversation("C001", "im", "chat", []);
      expect(conv.status).toBe("in_progress");
    });

    it("getConversation returns undefined for unknown ID", () => {
      expect(sm.getConversation("UNKNOWN")).toBeUndefined();
    });

    it("sets conversation status and updates stats", () => {
      sm.initConversation("C001", "im", "chat", []);
      sm.initConversation("C002", "mpim", "channel", []);

      sm.setConversationStatus("C001", "completed");
      sm.setConversationStatus("C002", "failed");

      const stats = sm.getStats();
      expect(stats.completedConversations).toBe(1);
      expect(stats.failedConversations).toBe(1);
    });

    it("sets Teams chat ID", () => {
      sm.initConversation("C001", "im", "chat", []);
      sm.setConversationTeamsChatId("C001", "chat-id-123");

      expect(sm.getConversation("C001")?.teamsChatId).toBe("chat-id-123");
    });

    it("sets Teams channel info", () => {
      sm.initConversation("C001", "im", "channel", []);
      sm.setConversationTeamsChannel("C001", "team-id", "channel-id");

      const conv = sm.getConversation("C001")!;
      expect(conv.teamsTeamId).toBe("team-id");
      expect(conv.teamsChannelId).toBe("channel-id");
    });

    it("tracks migration mode active state", () => {
      sm.initConversation("C001", "im", "chat", []);
      expect(sm.isConversationMigrationModeActive("C001")).toBe(false);

      sm.setConversationMigrationModeActive("C001", true);
      expect(sm.isConversationMigrationModeActive("C001")).toBe(true);

      sm.setConversationMigrationModeActive("C001", false);
      expect(sm.isConversationMigrationModeActive("C001")).toBe(false);
    });
  });

  describe("message operations", () => {
    let sm: StateManager;

    beforeEach(async () => {
      sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      sm.initConversation("C001", "im", "chat", []);
    });

    afterEach(async () => {
      await sm.close();
    });

    it("records a migrated message", () => {
      sm.recordMessage("C001", "1700000000.001", "teams-msg-id");

      expect(sm.isMessageMigrated("C001", "1700000000.001")).toBe(true);
      expect(sm.isMessageMigrated("C001", "1700000000.002")).toBe(false);
      expect(sm.getStats().migratedMessages).toBe(1);
    });

    it("records a file", () => {
      sm.recordFile("C001", "F001", "https://sp.com/file", "sp-item-1");

      const file = sm.isFileMigrated("C001", "F001");
      expect(file).toBeDefined();
      expect(file!.sharePointUrl).toBe("https://sp.com/file");
      expect(sm.getStats().filesUploaded).toBe(1);
    });

    it("records an error", () => {
      sm.recordError("C001", "1700000000.001", "API error", true);

      const errors = sm.getErrors();
      expect(errors).toHaveLength(1);
      expect(errors[0].conversationId).toBe("C001");
      expect(errors[0].error).toBe("API error");
      expect(errors[0].retryable).toBe(true);
      expect(sm.getStats().failedMessages).toBe(1);
    });

    it("records skipped messages", () => {
      sm.recordSkippedMessage("C001");
      sm.recordSkippedMessage("C001");

      expect(sm.getStats().skippedMessages).toBe(2);
    });

    it("updates conversation totals", () => {
      sm.updateConversationTotals("C001", 50);

      const convStats = sm.getConversationStats("C001");
      expect(convStats!.totalMessages).toBe(50);
      expect(sm.getStats().totalMessages).toBe(50);
    });
  });

  describe("global operations", () => {
    it("updates total conversations", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);

      sm.updateTotalConversations(10);
      expect(sm.getStats().totalConversations).toBe(10);
      await sm.close();
    });

    it("sets global status", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);

      sm.setStatus("completed");
      expect(sm.getState().status).toBe("completed");
      await sm.close();
    });

    it("getAllConversations returns all records", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);

      sm.initConversation("C001", "im", "chat", []);
      sm.initConversation("C002", "mpim", "channel", []);

      expect(sm.getAllConversations()).toHaveLength(2);
      await sm.close();
    });

    it("getErrors aggregates across conversations", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);

      sm.initConversation("C001", "im", "chat", []);
      sm.initConversation("C002", "mpim", "channel", []);
      sm.recordError("C001", "ts1", "error1", true);
      sm.recordError("C002", "ts2", "error2", false);

      const errors = sm.getErrors();
      expect(errors).toHaveLength(2);
      expect(errors.map((e) => e.conversationId)).toEqual(["C001", "C002"]);
      await sm.close();
    });
  });

  describe("persistence", () => {
    it("persists state to disk on flush", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      sm.initConversation("C001", "im", "chat", []);
      sm.recordMessage("C001", "ts1", "teams-1");
      await sm.flush();

      const data = JSON.parse(await fs.readFile(stateFile, "utf-8"));
      expect(data.conversations.C001).toBeDefined();
      expect(data.conversations.C001.messages.ts1).toBeDefined();
      await sm.close();
    });

    it("close stops periodic flush and writes final state", async () => {
      const sm = new StateManager(stateFile);
      await sm.load(defaultConfig);
      sm.startPeriodicFlush(60000); // long interval
      sm.initConversation("C001", "im", "chat", []);
      await sm.close();

      const data = JSON.parse(await fs.readFile(stateFile, "utf-8"));
      expect(data.conversations.C001).toBeDefined();
    });
  });
});
