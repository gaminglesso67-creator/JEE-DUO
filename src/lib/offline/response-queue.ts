"use client";

import { openDB, type IDBPDatabase } from "idb";
import type { ResponseStatus } from "@/lib/types";

const DB_NAME = "jee-duo-offline-cbt-v1";
const STORE_RESPONSES = "pending_responses";
const STORE_STATE = "attempt_ui_state";

export interface QueuedResponseRecord {
  key: string; // `${userId}:${attemptId}:${questionId}`
  scopeKey: string; // `${userId}:${attemptId}`
  question_id: string;
  selected_answer: string | null;
  response_status: ResponseStatus;
  revision_number: number;
  client_updated_at: string;
  synced: boolean;
}

export interface CachedAttemptUiState {
  scopeKey: string;
  current_question_id: string;
  updated_at: string;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> | null {
  if (typeof window === "undefined" || !("indexedDB" in window)) return null;
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_RESPONSES)) {
          const store = db.createObjectStore(STORE_RESPONSES, {
            keyPath: "key",
          });
          store.createIndex("by_scope", "scopeKey");
        }
        if (!db.objectStoreNames.contains(STORE_STATE)) {
          db.createObjectStore(STORE_STATE, { keyPath: "scopeKey" });
        }
      },
    });
  }
  return dbPromise;
}

export async function saveQueuedResponseLocal(params: {
  userId: string;
  attemptId: string;
  questionId: string;
  selectedAnswer: string | null;
  responseStatus: ResponseStatus;
  revisionNumber: number;
  synced: boolean;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const scopeKey = `${params.userId}:${params.attemptId}`;
  const key = `${scopeKey}:${params.questionId}`;
  const rec: QueuedResponseRecord = {
    key,
    scopeKey,
    question_id: params.questionId,
    selected_answer: params.selectedAnswer,
    response_status: params.responseStatus,
    revision_number: params.revisionNumber,
    client_updated_at: new Date().toISOString(),
    synced: params.synced,
  };
  await db.put(STORE_RESPONSES, rec);
}

export async function loadScopedQueuedResponses(
  userId: string,
  attemptId: string
): Promise<QueuedResponseRecord[]> {
  const db = await getDb();
  if (!db) return [];
  const scopeKey = `${userId}:${attemptId}`;
  return db.getAllFromIndex(STORE_RESPONSES, "by_scope", scopeKey);
}

export async function markResponsesSyncedLocal(
  userId: string,
  attemptId: string,
  acked: Array<{ question_id: string; revision_number: number }>
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const scopeKey = `${userId}:${attemptId}`;
  const tx = db.transaction(STORE_RESPONSES, "readwrite");
  for (const item of acked) {
    const key = `${scopeKey}:${item.question_id}`;
    const existing = (await tx.store.get(key)) as QueuedResponseRecord | undefined;
    if (existing && existing.revision_number <= item.revision_number) {
      existing.synced = true;
      await tx.store.put(existing);
    }
  }
  await tx.done;
}

export async function saveCurrentQuestionLocal(
  userId: string,
  attemptId: string,
  questionId: string
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const scopeKey = `${userId}:${attemptId}`;
  const state: CachedAttemptUiState = {
    scopeKey,
    current_question_id: questionId,
    updated_at: new Date().toISOString(),
  };
  await db.put(STORE_STATE, state);
}

export async function loadCurrentQuestionLocal(
  userId: string,
  attemptId: string
): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const rec = (await db.get(
    STORE_STATE,
    `${userId}:${attemptId}`
  )) as CachedAttemptUiState | undefined;
  return rec?.current_question_id ?? null;
}

export async function clearAttemptLocalCache(
  userId: string,
  attemptId: string
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const scopeKey = `${userId}:${attemptId}`;
  const all = await db.getAllFromIndex(STORE_RESPONSES, "by_scope", scopeKey);
  const tx = db.transaction([STORE_RESPONSES, STORE_STATE], "readwrite");
  for (const rec of all) {
    await tx.objectStore(STORE_RESPONSES).delete(rec.key);
  }
  await tx.objectStore(STORE_STATE).delete(scopeKey);
  await tx.done;
}
