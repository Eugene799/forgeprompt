import { Ollama } from "ollama";

/**
 * Ollama Cloud client.
 *
 * This module is server-only. It reads OLLAMA_API_KEY from the server
 * environment and sends it to https://ollama.com as an Authorization header.
 * Never import this file from a "use client" component.
 */

export const OLLAMA_HOST = "https://ollama.com";
export const OLLAMA_DEFAULT_MODEL = "glm-5.3-flash";

export interface OllamaChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface OllamaChatOptions {
  messages: OllamaChatMessage[];
  model?: string;
  format?: string | object;
  temperature?: number;
  think?: boolean | "high" | "medium" | "low";
  timeoutMs?: number;
}

export interface OllamaChatResult {
  content: string;
  model: string;
}

export function ollamaConfigured(): boolean {
  return Boolean(process.env.OLLAMA_API_KEY?.trim());
}

/** Returns a short, safe error description. It never includes the API key. */
export function describeOllamaError(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { name?: string; message?: string; status?: number; status_code?: number };
    const status = e.status ?? e.status_code;
    const message = e.message || String(err);
    return status ? `HTTP ${status}: ${message}` : `${e.name ? `${e.name}: ` : ""}${message}`;
  }
  return String(err);
}

/**
 * Sends a non-streaming chat request to Ollama Cloud and returns the reply.
 * The API key is passed explicitly on every client instance. The model defaults
 * to OLLAMA_MODEL when set, otherwise glm-5.3-flash.
 */
export async function ollamaChat(options: OllamaChatOptions): Promise<OllamaChatResult> {
  const key = process.env.OLLAMA_API_KEY?.trim();
  if (!key) {
    throw new Error("OLLAMA_API_KEY is not set.");
  }

  const model = options.model?.trim() || process.env.OLLAMA_MODEL?.trim() || OLLAMA_DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs ?? 180000;
  const controller = new AbortController();

  const ollama = new Ollama({
    host: OLLAMA_HOST,
    headers: { Authorization: `Bearer ${key}` },
    // The Ollama client only aborts streaming requests by itself, so inject our
    // own signal to make the timeout cancel the real HTTP request.
    fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
  });

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const request = ollama.chat({
      model,
      messages: options.messages,
      stream: false,
      format: options.format,
      think: options.think,
      options: options.temperature !== undefined ? { temperature: options.temperature } : undefined,
    });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`Ollama request timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
    });

    const response = await Promise.race([request, timeout]);
    return {
      content: response.message?.content ?? "",
      model: response.model || model,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
