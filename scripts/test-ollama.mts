/**
 * Sends one real chat request to Ollama Cloud through the app's Ollama client
 * (src/lib/ollama.ts) and prints the reply.
 *
 * Run from the project root:
 *   npm run test:ollama
 * or directly:
 *   node --env-file-if-exists=.env.local scripts/test-ollama.mts
 */
import {
  OLLAMA_DEFAULT_MODEL,
  OLLAMA_HOST,
  describeOllamaError,
  ollamaChat,
  ollamaConfigured,
} from "../src/lib/ollama.ts";

async function main() {
  if (!ollamaConfigured()) {
    console.error("OLLAMA_API_KEY is not set. Add it to .env.local or your environment, then run this again.");
    process.exit(1);
  }

  const model = process.env.OLLAMA_MODEL?.trim() || OLLAMA_DEFAULT_MODEL;
  console.log(`Host: ${OLLAMA_HOST}`);
  console.log(`Model: ${model}`);
  console.log("Sending chat request...");

  try {
    const reply = await ollamaChat({
      model,
      think: false,
      messages: [
        {
          role: "system",
          content: "You are a helpful assistant inside PromptForge AI Studio, a filmmaking and content planning app. Be brief.",
        },
        {
          role: "user",
          content: "In one short sentence, tell a filmmaker what PromptForge AI Studio helps them do.",
        },
      ],
    });
    console.log(`\n--- Ollama reply (model: ${reply.model}) ---`);
    console.log(reply.content);
  } catch (err) {
    console.error("Ollama request failed:", describeOllamaError(err));
    process.exit(1);
  }
}

void main();
