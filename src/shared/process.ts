import path from "node:path";
import { fileURLToPath } from "node:url";

// True when the given module (pass `import.meta.url`) is the script Node was started with, so a module can
// export factories for tests and still start itself when run directly.
export function isMainModule(moduleUrl: string): boolean {
	if (!process.argv[1]) {
		return false;
	}

	const normalize = (filePath: string) => {
		const resolved = path.resolve(filePath);
		return process.platform === "win32" ? resolved.toLowerCase() : resolved;
	};
	return normalize(fileURLToPath(moduleUrl)) === normalize(process.argv[1]);
}
