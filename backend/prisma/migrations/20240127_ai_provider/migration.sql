-- OpenAI-compatible model provider next to Ollama
ALTER TABLE "Settings" ADD COLUMN "aiProvider" TEXT NOT NULL DEFAULT 'ollama';
ALTER TABLE "Settings" ADD COLUMN "aiOpenaiUrl" TEXT;
ALTER TABLE "Settings" ADD COLUMN "aiApiKey" TEXT;
