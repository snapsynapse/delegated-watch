// Writing files only their owner should read. Receipts and a person's record
// hold no prompts, but they do say when someone worked, with what, and how
// much, so on a shared machine they are nobody else's to open.
//
// A new file is 0600 and a new directory 0700. A directory that already exists
// keeps the mode its owner gave it, and so does a file that is appended to; a
// file that is replaced gets the new mode.

import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { recordPaths } from "./record-paths.js";

export const PRIVATE_FILE = 0o600;
export const PRIVATE_DIR = 0o700;

// The shipped demo is public and tracked; a person's own record is neither.
export const recordFileMode = () => (recordPaths().mode === "record" ? PRIVATE_FILE : 0o644);

export const atomicWriteText = async (path, content, mode = PRIVATE_FILE) => {
  await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIR });
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { flag: "wx", mode: PRIVATE_FILE });
    if (mode !== PRIVATE_FILE) await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch {
      // Nothing to clean when creation or rename did not leave a temp file.
    }
    throw error;
  }
};

export const appendPrivate = async (path, text) => {
  await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIR });
  await appendFile(path, text, { encoding: "utf8", mode: PRIVATE_FILE });
};
