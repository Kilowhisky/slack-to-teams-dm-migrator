import { SlackClient } from "../slack/client";
import { SlackUserResolver } from "../slack/users";
import { fetchDMConversations } from "../slack/conversations";
import { logger } from "../utils/logger";
import type { SlackDMConversation } from "../state/types";

export interface ListConversationsOptions {
  slackToken: string;
  types: "im" | "mpim" | "both";
  skipBotDms: boolean;
  json?: boolean;
}

interface ConversationOutput {
  id: string;
  type: string;
  participants: Array<{ id: string; displayName: string }>;
  name?: string;
}

export async function listConversations(options: ListConversationsOptions): Promise<void> {
  const client = new SlackClient({ token: options.slackToken });
  const team = await client.testAuth();
  logger.info(`Connected to Slack workspace: ${team}`);

  const slackTypes = options.types === "both" ? "im,mpim" : options.types;
  const conversations = await fetchDMConversations(client, {
    types: slackTypes as "im" | "mpim" | "im,mpim",
    skipBotDms: options.skipBotDms,
  });

  // Filter out empty conversations (no participants)
  const valid = conversations.filter((c) => c.participants.length > 0);

  // Resolve user names
  const allUserIds = new Set<string>();
  for (const conv of valid) {
    for (const userId of conv.participants) {
      allUserIds.add(userId);
    }
  }

  const resolver = new SlackUserResolver(client);
  await resolver.resolveAll([...allUserIds]);

  const output: ConversationOutput[] = valid.map((conv) => ({
    id: conv.id,
    type: conv.type,
    participants: conv.participants.map((uid) => ({
      id: uid,
      displayName: resolver.getDisplayName(uid),
    })),
    name: conv.name,
  }));

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  const imConvs = output.filter((c) => c.type === "im");
  const mpimConvs = output.filter((c) => c.type === "mpim");

  if (imConvs.length > 0) {
    console.log(`\n=== 1:1 DMs (${imConvs.length}) ===`);
    for (const conv of imConvs) {
      const names = conv.participants.map((p) => p.displayName).join(", ");
      console.log(`  ${conv.id}  ${names}`);
    }
  }

  if (mpimConvs.length > 0) {
    console.log(`\n=== Group DMs (${mpimConvs.length}) ===`);
    for (const conv of mpimConvs) {
      const names = conv.participants.map((p) => p.displayName).join(", ");
      const label = conv.name ? `${conv.name} — ` : "";
      console.log(`  ${conv.id}  ${label}${names}`);
    }
  }

  console.log(
    `\nTotal: ${imConvs.length} 1:1 DMs, ${mpimConvs.length} group DMs`
  );
}
