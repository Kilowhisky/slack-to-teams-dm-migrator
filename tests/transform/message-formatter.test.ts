import { describe, it, expect } from "vitest";
import {
  formatMessageForMigration,
  type UserMapping,
} from "../../src/transform/message-formatter";
import type { NormalizedSlackMessage } from "../../src/state/types";

function makeMapping(
  aad: Record<string, string> = {},
  names: Record<string, string> = {}
): UserMapping {
  return {
    aadIds: new Map(Object.entries(aad)),
    displayNames: new Map(Object.entries(names)),
  };
}

function makeMsg(overrides: Partial<NormalizedSlackMessage> = {}): NormalizedSlackMessage {
  return {
    ts: "1700000000.000100",
    user: "U001",
    text: "Hello world",
    isThreadParent: false,
    ...overrides,
  };
}

describe("formatMessageForMigration", () => {
  describe("user attribution", () => {
    it("sets from.user when AAD mapping exists", () => {
      const mapping = makeMapping(
        { U001: "aad-001" },
        { U001: "Alice" }
      );
      const result = formatMessageForMigration(makeMsg(), { userMapping: mapping });

      expect(result.from).toBeDefined();
      expect(result.from!.user.id).toBe("aad-001");
      expect(result.from!.user.displayName).toBe("Alice");
      expect(result.from!.user.userIdentityType).toBe("aadUser");
      expect(result.body.content).not.toContain("<b>[Alice]</b>");
    });

    it("prepends display name and omits from when no AAD mapping", () => {
      const mapping = makeMapping({}, { U001: "Bob Smith" });
      const result = formatMessageForMigration(makeMsg(), { userMapping: mapping });

      expect(result.from).toBeUndefined();
      expect(result.body.content).toMatch(/^<b>\[Bob Smith\]<\/b> /);
    });

    it("uses user ID as display name when no display name mapping", () => {
      const mapping = makeMapping({}, {});
      const result = formatMessageForMigration(makeMsg(), { userMapping: mapping });

      expect(result.from).toBeUndefined();
      expect(result.body.content).toMatch(/^<b>\[U001\]<\/b> /);
    });

    it("escapes HTML in display names for bot attribution", () => {
      const mapping = makeMapping({}, { U001: 'Bob <script>alert("xss")</script>' });
      const result = formatMessageForMigration(makeMsg(), { userMapping: mapping });

      expect(result.body.content).not.toContain("<script>");
      expect(result.body.content).toContain("&lt;script&gt;");
    });
  });

  describe("timestamps", () => {
    it("converts Slack ts to ISO 8601 createdDateTime", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({ ts: "1700000000.000100" }),
        { userMapping: mapping }
      );

      expect(result.createdDateTime).toBe("2023-11-14T22:13:20.000Z");
    });
  });

  describe("message body", () => {
    it("converts mrkdwn to HTML", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({ text: "Hello *bold* _italic_" }),
        { userMapping: mapping }
      );

      expect(result.body.contentType).toBe("html");
      expect(result.body.content).toContain("<b>bold</b>");
      expect(result.body.content).toContain("<i>italic</i>");
    });

    it("resolves user mentions via displayNames", () => {
      const mapping = makeMapping(
        { U001: "aad-001" },
        { U001: "Alice", U002: "Bob" }
      );
      const result = formatMessageForMigration(
        makeMsg({ text: "Hey <@U002>!" }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("Bob");
    });
  });

  describe("subtypes", () => {
    it("formats channel_join as italic system message", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({ subtype: "channel_join", text: "" }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("<i>Alice joined the conversation</i>");
    });

    it("formats me_message with display name", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({ subtype: "me_message", text: "waves hello" }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("<i>Alice waves hello</i>");
    });

    it("bot attribution still applies to subtype messages for unmapped users", () => {
      const mapping = makeMapping({}, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({ subtype: "channel_join", text: "" }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("<b>[Alice]</b>");
    });
  });

  describe("reactions", () => {
    it("appends reactions as HTML", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({
          reactions: [
            { name: "thumbsup", count: 3, users: ["U001", "U002", "U003"] },
            { name: "heart", count: 1, users: ["U002"] },
          ],
        }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("Reactions:");
      expect(result.body.content).toContain(":thumbsup: 3");
      expect(result.body.content).toContain(":heart: 1");
    });
  });

  describe("file attachments", () => {
    it("appends file link with size when no uploaded version", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({
          files: [
            {
              id: "F001",
              name: "report.pdf",
              urlPrivate: "https://slack.com/files/report.pdf",
              mimetype: "application/pdf",
              size: 1048576,
            },
          ],
        }),
        { userMapping: mapping }
      );

      expect(result.body.content).toContain("report.pdf");
      expect(result.body.content).toContain("1.0 MB");
    });

    it("uses uploaded file URL when available", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const uploadedFiles = new Map([
        ["F001", { url: "https://teams.sharepoint.com/report.pdf", name: "report.pdf" }],
      ]);

      const result = formatMessageForMigration(
        makeMsg({
          files: [
            {
              id: "F001",
              name: "report.pdf",
              urlPrivate: "https://slack.com/files/report.pdf",
              mimetype: "application/pdf",
              size: 1048576,
            },
          ],
        }),
        { userMapping: mapping, uploadedFiles }
      );

      expect(result.body.content).toContain("https://teams.sharepoint.com/report.pdf");
      expect(result.attachments).toHaveLength(1);
      expect(result.attachments![0].contentType).toBe("reference");
      expect(result.attachments![0].contentUrl).toBe("https://teams.sharepoint.com/report.pdf");
    });

    it("does not add attachments array when no uploaded files", () => {
      const mapping = makeMapping({ U001: "aad-001" }, { U001: "Alice" });
      const result = formatMessageForMigration(
        makeMsg({
          files: [
            {
              id: "F001",
              name: "report.pdf",
              urlPrivate: "https://slack.com/files/report.pdf",
              mimetype: "application/pdf",
              size: 1024,
            },
          ],
        }),
        { userMapping: mapping }
      );

      expect(result.attachments).toBeUndefined();
    });
  });
});
