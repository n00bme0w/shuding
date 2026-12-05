import type { KnowledgeEvidence } from '../../shared/knowledge';
import type { AgentTask, ConversationAnchor, ConversationContext, ConversationReadingContext, ConversationReadingPosition } from '../../shared';
import { getDb } from '../connection';


export type StoredConversation = {
  id: string;
  documentFingerprint: string;
  contextKind: ConversationContext['kind'];
  anchorId: string | null;
  contextJson: string;
  sourceJson: string;
  quote: string;
  pageIndex: number;
  messagesJson: string;
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ConversationPersist = {
  id: string;
  documentFingerprint: string;
  context: ConversationContext;
  source: { quote: string; pageIndex: number; kind: string; documentFingerprint: string; contextAnchors?: ConversationAnchor[]; readingContext?: ConversationReadingContext; activeContextAnchorId?: string; agentTasks?: AgentTask[]; knowledgeEvidence?: KnowledgeEvidence[]; readingPosition?: ConversationReadingPosition };
  messages: unknown[];
  lastUsedAt: number;
};

export function saveConversation(conversation: ConversationPersist) {
  const database = getDb();
  const now = new Date().toISOString();
  const stored: StoredConversation = {
    id: conversation.id,
    documentFingerprint: conversation.documentFingerprint,
    contextKind: conversation.context.kind,
    anchorId: conversation.context.kind === 'saved-anchor' ? conversation.context.anchorId : null,
    contextJson: JSON.stringify(conversation.context),
    sourceJson: JSON.stringify(conversation.source),
    quote: conversation.source.quote,
    pageIndex: conversation.source.pageIndex,
    messagesJson: JSON.stringify(conversation.messages),
    lastUsedAt: new Date(conversation.lastUsedAt).toISOString(),
    createdAt: now,
    updatedAt: now
  };
  database.prepare(
    `insert into conversations (
      id, documentFingerprint, contextKind, anchorId, contextJson, sourceJson,
      quote, pageIndex, messagesJson, lastUsedAt, createdAt, updatedAt
    ) values (
      @id, @documentFingerprint, @contextKind, @anchorId, @contextJson, @sourceJson,
      @quote, @pageIndex, @messagesJson, @lastUsedAt, @createdAt, @updatedAt
    )
    on conflict(id) do update set
      contextKind = excluded.contextKind,
      anchorId = excluded.anchorId,
      contextJson = excluded.contextJson,
      sourceJson = excluded.sourceJson,
      quote = excluded.quote,
      pageIndex = excluded.pageIndex,
      messagesJson = excluded.messagesJson,
      lastUsedAt = excluded.lastUsedAt,
      updatedAt = excluded.updatedAt`
  ).run(stored);
}

export function getConversation(id: string): StoredConversation | null {
  const database = getDb();
  return database.prepare(
    `select id, documentFingerprint, contextKind, anchorId, contextJson, sourceJson,
            quote, pageIndex, messagesJson, lastUsedAt, createdAt, updatedAt
     from conversations
     where id = @id`
  ).get({ id }) as StoredConversation | undefined ?? null;
}

export function listConversationsByDocument(documentFingerprint: string): StoredConversation[] {
  const database = getDb();
  return database.prepare(
    `select id, documentFingerprint, contextKind, anchorId, contextJson, sourceJson,
            quote, pageIndex, messagesJson, lastUsedAt, createdAt, updatedAt
     from conversations
     where documentFingerprint = @documentFingerprint
     order by lastUsedAt desc, id asc`
  ).all({ documentFingerprint }) as StoredConversation[];
}

export function deleteConversation(id: string) {
  const database = getDb();
  database.prepare('delete from conversations where id = @id').run({ id });
}
