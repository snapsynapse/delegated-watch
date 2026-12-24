import { copyFile } from "node:fs/promises";

// write-ok: a public guide and its public copy.
await copyFile("docs/.well-known/assistant-guide.txt", "assistant-guide.txt");
