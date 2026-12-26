import type { SupabaseClient } from '@supabase/supabase-js';
import type { ConversationDbRow, MessageDbRow } from '@twiggy/shared';
import { measureDbCall } from '../utils/requestTiming.js';

const CONVERSATION_COLUMNS = 'id, user_id, title, created_at, updated_at';
const MESSAGE_COLUMNS = 'id, conversation_id, role, content, metadata, created_at';

export async function listConversationsByUser(
  client: SupabaseClient,
  userId: string,
  limit = 50,
): Promise<ConversationDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('conversations')
      .select(CONVERSATION_COLUMNS)
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(limit),
  );
  if (error) throw error;
  return (data ?? []) as ConversationDbRow[];
}

export async function findConversationByIdAndUser(
  client: SupabaseClient,
  conversationId: string,
  userId: string,
): Promise<ConversationDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('conversations')
      .select(CONVERSATION_COLUMNS)
      .eq('id', conversationId)
      .eq('user_id', userId)
      .maybeSingle(),
  );
  if (error) throw error;
  return data as ConversationDbRow | null;
}

export async function insertConversation(
  client: SupabaseClient,
  userId: string,
  title: string,
): Promise<ConversationDbRow> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('conversations')
      .insert({ user_id: userId, title })
      .select(CONVERSATION_COLUMNS)
      .single(),
  );
  if (error) throw error;
  return data as ConversationDbRow;
}

export async function updateConversationTitle(
  client: SupabaseClient,
  conversationId: string,
  userId: string,
  title: string,
): Promise<ConversationDbRow | null> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('conversations')
      .update({ title })
      .eq('id', conversationId)
      .eq('user_id', userId)
      .select(CONVERSATION_COLUMNS)
      .maybeSingle(),
  );
  if (error) throw error;
  return data as ConversationDbRow | null;
}

export async function touchConversationUpdatedAt(
  client: SupabaseClient,
  conversationId: string,
  userId: string,
  nowIso: string,
): Promise<void> {
  await measureDbCall(() =>
    client
      .from('conversations')
      .update({ updated_at: nowIso })
      .eq('id', conversationId)
      .eq('user_id', userId),
  );
}

export async function deleteConversationByIdAndUser(
  client: SupabaseClient,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('conversations')
      .delete()
      .eq('id', conversationId)
      .eq('user_id', userId)
      .select('id'),
  );
  if (error) throw error;
  return (data ?? []).length > 0;
}

export async function listMessagesByConversation(
  client: SupabaseClient,
  conversationId: string,
  limit = 100,
): Promise<MessageDbRow[]> {
  const { data, error } = await measureDbCall(() =>
    client
      .from('messages')
      .select(MESSAGE_COLUMNS)
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(limit),
  );
  if (error) throw error;
  return (data ?? []) as MessageDbRow[];
}

export async function insertMessage(
  client: SupabaseClient,
  input: {
    conversation_id: string;
    role: 'user' | 'assistant' | 'tool';
    content: string;
    metadata: Record<string, unknown>;
  },
): Promise<MessageDbRow> {
  const { data, error } = await measureDbCall(() =>
    client.from('messages').insert(input).select(MESSAGE_COLUMNS).single(),
  );
  if (error) throw error;
  return data as MessageDbRow;
}
