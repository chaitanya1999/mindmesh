import fs from "node:fs";
import path from "node:path";

const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 40;

function pauseSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Writes a file so that it always holds either the old or the new text: a temp file in the same folder, flushed to
// disk, then renamed over the target. On Windows another process (an editor, a virus scanner, the MCP process) can
// hold the target for a moment, so the rename is retried briefly. On failure the temp file is removed, the target is
// unchanged, and the error is thrown.
export function writeFileAtomic(filePath: string, text: string): void {
	const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
	try {
		const fd = fs.openSync(tempPath, "w");
		try {
			fs.writeFileSync(fd, text);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		for (let attempt = 1; ; attempt += 1) {
			try {
				fs.renameSync(tempPath, filePath);
				return;
			} catch (error) {
				if (!RENAME_RETRY_CODES.has((error as NodeJS.ErrnoException).code ?? "") || attempt >= RENAME_ATTEMPTS) {
					throw error;
				}
				pauseSync(RENAME_RETRY_MS * attempt);
			}
		}
	} catch (error) {
		fs.rmSync(tempPath, { force: true });
		throw error;
	}
}
