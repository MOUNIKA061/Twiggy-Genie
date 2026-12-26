import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ConversationDbRow,
  ConversationMessage,
  ConversationSummary,
  MessageDbRow,
} from '@twiggy/shared';
import {
  deleteConversationByIdAndUser,
  findConversationByIdAndUser,
  insertConversation,
  insertMessage,
  listConversationsByUser,
  listMessagesByConversation,
  touchConversationUpdatedAt,
  updateConversationTitle,
} from '../repositories/conversation.repository.js';
import { AppError } from '../utils/errors.js';

export function toConversationSummary(row: ConversationDbRow): ConversationSummary {
  return {
    id: row.id,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toConversationMessage(row: MessageDbRow): ConversationMessage {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    role: row.role,
    content: row.content,
    metadata: row.metadata ?? {},
    created_at: row.created_at,
  };
}

export function deriveConversationTitle(firstMessage: string): string {
  const clean = firstMessage.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New conversation';
  return clean.length <= 52 ? clean : `${clean.slice(0, 49).trimEnd()}…`;
}

export async function listUserConversations(
  adminClient: SupabaseClient,
  userId: string,
): Promise<ConversationSummary[]> {
  const rows = await listConversationsByUser(adminClient, userId);
  return rows.map(toConversationSummary);
}

export async function getOrCreateConversation(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string | undefined,
  firstMessage: string,
): Promise<ConversationSummary> {
  if (conversationId) {
    const existing = await findConversationByIdAndUser(adminClient, conversationId, userId);
    if (!existing) {
      throw new AppError({
        statusCode: 404,
        code: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found for this account',
      });
    }
    return toConversationSummary(existing);
  }

  const created = await insertConversation(
    adminClient,
    userId,
    deriveConversationTitle(firstMessage),
  );
  return toConversationSummary(created);
}

export async function getOwnedConversation(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string,
): Promise<{ conversation: ConversationSummary; messages: ConversationMessage[] }> {
  const row = await findConversationByIdAndUser(adminClient, conversationId, userId);
  if (!row) {
    throw new AppError({
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: 'Conversation not found for this account',
    });
  }

  const msgRows = await listMessagesByConversation(adminClient, conversationId);
  return {
    conversation: toConversationSummary(row),
    messages: msgRows.map(toConversationMessage),
  };
}

export async function renameOwnedConversation(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string,
  title: string,
): Promise<ConversationSummary> {
  const updated = await updateConversationTitle(adminClient, conversationId, userId, title);
  if (!updated) {
    throw new AppError({
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: 'Conversation not found for this account',
    });
  }
  return toConversationSummary(updated);
}

export async function deleteOwnedConversation(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string,
): Promise<{ id: string; deleted: true }> {
  const deleted = await deleteConversationByIdAndUser(adminClient, conversationId, userId);
  if (!deleted) {
    throw new AppError({
      statusCode: 404,
      code: 'CONVERSATION_NOT_FOUND',
      message: 'Conversation not found for this account',
    });
  }
  return { id: conversationId, deleted: true };
}

export async function appendConversationMessage(
  adminClient: SupabaseClient,
  userId: string,
  conversationId: string,
  input: {
    role: 'user' | 'assistant' | 'tool';
    content: string;
    metadata?: Record<string, unknown>;
  },
  now: Date = new Date(),
): Promise<ConversationMessage> {
  const saved = await insertMessage(adminClient, {
    conversation_id: conversationId,
    role: input.role,
    content: input.content,
    metadata: input.metadata ?? {},
  });
  await touchConversationUpdatedAt(adminClient, conversationId, userId, now.toISOString());
  return toConversationMessage(saved);
}
