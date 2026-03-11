import { vi } from "vitest";
import type { TeamsMessagePayload } from "../../src/state/types";

/**
 * Creates a mock TeamsClient with all Graph API methods stubbed.
 */
export function createMockTeamsClient() {
  let messageCounter = 0;

  const graphApiMock = {
    api: vi.fn().mockReturnThis(),
    version: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    filter: vi.fn().mockReturnThis(),
    top: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
    get: vi.fn().mockResolvedValue({ value: [] }),
    post: vi.fn().mockImplementation(async (payload: TeamsMessagePayload) => ({
      id: `teams-msg-${++messageCounter}`,
      createdDateTime: payload.createdDateTime,
    })),
    put: vi.fn().mockResolvedValue({ id: "uploaded-item", webUrl: "https://sp.com/file" }),
    patch: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  };

  const limiterMock = {
    schedule: vi.fn().mockImplementation(async (fn: () => Promise<unknown>) => fn()),
  };

  return {
    graph: graphApiMock,
    limiter: limiterMock,
    testConnection: vi.fn().mockResolvedValue(undefined),
    _messageCounter: () => messageCounter,
    _resetCounter: () => { messageCounter = 0; },
  };
}

/**
 * Creates a mock SlackClient with basic stubs.
 */
export function createMockSlackClient() {
  return {
    web: {
      conversations: {
        list: vi.fn().mockResolvedValue({ channels: [], response_metadata: {} }),
        members: vi.fn().mockResolvedValue({ members: [], response_metadata: {} }),
        history: vi.fn().mockResolvedValue({ messages: [], has_more: false }),
        replies: vi.fn().mockResolvedValue({ messages: [] }),
      },
      users: {
        info: vi.fn().mockResolvedValue({
          user: { id: "U001", profile: { display_name: "Test User" } },
        }),
        list: vi.fn().mockResolvedValue({ members: [], response_metadata: {} }),
      },
    },
    limiter: {
      schedule: vi.fn().mockImplementation(async (fn: () => Promise<unknown>) => fn()),
    },
    testAuth: vi.fn().mockResolvedValue("test-workspace"),
  };
}

/**
 * Captures all posted message payloads from a mock TeamsClient.
 */
export function capturePostedMessages(mockClient: ReturnType<typeof createMockTeamsClient>) {
  const messages: TeamsMessagePayload[] = [];

  mockClient.graph.post.mockImplementation(async (payload: TeamsMessagePayload) => {
    messages.push(payload);
    return { id: `teams-msg-${messages.length}` };
  });

  return messages;
}
