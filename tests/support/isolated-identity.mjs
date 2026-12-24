// Import for its side effect: scripts a test starts from the real checkout keep
// their generated identity in a temporary file, never in config/identity.json.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TOKEN_DASHBOARD_IDENTITY_FILE = join(mkdtempSync(join(tmpdir(), "dw-identity-")), "identity.json");
