import * as fs from "fs/promises";
import type { DMMigrationState } from "../state/types";

export interface StatusOptions {
  stateFile: string;
  json?: boolean;
}

function pct(num: number, total: number): string {
  if (total === 0) return "0%";
  return `${Math.round((num / total) * 100)}%`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function renderText(state: DMMigrationState, stateFilePath: string): void {
  const s = state.stats;

  const statusLabel =
    state.status === "completed"
      ? "\u2713 completed"
      : state.status === "failed"
        ? "\u2717 failed"
        : "... in progress";

  console.log(`\nDM Migration Status: ${statusLabel}`);
  console.log(`Mode: ${state.config.mode}`);

  console.log(`\nConversations:`);
  console.log(
    `  Total:     ${s.totalConversations}`
  );
  console.log(
    `  Completed: ${s.completedConversations}  (${pct(s.completedConversations, s.totalConversations)})`
  );
  console.log(`  Failed:    ${s.failedConversations}`);
  console.log(`  Skipped:   ${s.skippedConversations}`);

  console.log(`\nMessages:`);
  console.log(
    `  Total:     ${s.totalMessages}`
  );
  console.log(
    `  Migrated:  ${s.migratedMessages}  (${pct(s.migratedMessages, s.totalMessages)})`
  );
  console.log(`  Skipped:   ${s.skippedMessages}`);
  console.log(`  Failed:    ${s.failedMessages}`);
  console.log(`  Files:     ${s.filesUploaded} uploaded`);

  console.log(`\nStarted:     ${formatDate(s.startedAt)}`);
  console.log(`Last update: ${formatDate(s.lastUpdatedAt)}`);

  // Per-conversation details
  const conversations = Object.values(state.conversations);
  const active = conversations.filter((c) => c.status === "in_progress");
  const failed = conversations.filter((c) => c.status === "failed");

  if (active.length > 0) {
    console.log(`\nActive conversations:`);
    for (const conv of active) {
      const names = conv.participants.map((p) => p.displayName).join(", ");
      const progress = pct(conv.stats.migratedMessages, conv.stats.totalMessages);
      const modeLabel = conv.destinationMode === "chat" ? "chat" : "channel";
      console.log(`  ${conv.slackConversationId} (${modeLabel}) ${names}: ${progress}`);
      if (conv.migrationModeActive) {
        console.log(`    Migration mode: ACTIVE`);
      }
    }
  }

  if (failed.length > 0) {
    console.log(`\nFailed conversations:`);
    for (const conv of failed) {
      const names = conv.participants.map((p) => p.displayName).join(", ");
      console.log(`  ${conv.slackConversationId} ${names}: ${conv.errors.length} errors`);
      for (const err of conv.errors.slice(0, 3)) {
        console.log(`    ${err.slackTs}: ${err.error}`);
      }
      if (conv.errors.length > 3) {
        console.log(`    ... and ${conv.errors.length - 3} more`);
      }
    }
  }

  console.log(`\nState file: ${stateFilePath}`);
  console.log(`  ${conversations.length} conversation records`);
}

export async function showStatus(options: StatusOptions): Promise<void> {
  let data: string;
  try {
    data = await fs.readFile(options.stateFile, "utf-8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      console.error(`State file not found: ${options.stateFile}`);
    } else {
      console.error(`Failed to read state file: ${err instanceof Error ? err.message : err}`);
    }
    process.exitCode = 1;
    return;
  }

  let state: DMMigrationState;
  try {
    state = JSON.parse(data) as DMMigrationState;
  } catch {
    console.error("State file is not valid JSON.");
    process.exitCode = 1;
    return;
  }

  if (options.json) {
    console.log(JSON.stringify(state, null, 2));
  } else {
    renderText(state, options.stateFile);
  }
}
