// Loads a module that depends on an optional npm package (a database driver or provider SDK). The provider
// factories load only the configured provider this way, so packages of unused providers need not be installed.
// A missing package becomes an error that names it and how to install it; any other failure passes through.
export async function importOptional(load, { packageName, usedFor }) {
	try {
		return await load();
	} catch (error) {
		const message = String(error?.message ?? "");
		if (error?.code === "ERR_MODULE_NOT_FOUND" && message.includes(`'${packageName}'`)) {
			throw new Error(`${usedFor} needs the npm package "${packageName}", which is not installed. Run: npm install ${packageName}`, { cause: error });
		}
		throw error;
	}
}
