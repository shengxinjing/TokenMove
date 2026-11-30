import fs from "node:fs/promises";

const RETRY_DELAYS_MS = [15, 30, 60, 100, 150] as const;
const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const IGNORED_WIN32_CHMOD_CODES = new Set([
  "EPERM",
  "ENOTSUP",
  "EOPNOTSUPP",
  "EINVAL",
]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export interface RenameWithRetryOptions {
  platform?: NodeJS.Platform;
  renameFn?: (fromPath: string, toPath: string) => Promise<void>;
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * Rename a file atomically, retrying transient NTFS lock errors (EPERM/EBUSY/EACCES)
 * on Windows or when a custom renameFn is injected for deterministic testing.
 */
export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  options: RenameWithRetryOptions = {},
): Promise<void> {
  const renameFn = options.renameFn ?? fs.rename;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const shouldRetry =
    options.platform !== undefined
      ? options.platform === "win32"
      : process.platform === "win32" || options.renameFn !== undefined;

  const maxAttempts = shouldRetry ? RETRY_DELAYS_MS.length + 1 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      await renameFn(fromPath, toPath);
      return;
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      const delayMs = RETRY_DELAYS_MS[attempt];
      if (
        !shouldRetry ||
        delayMs === undefined ||
        typeof code !== "string" ||
        !RETRYABLE_RENAME_CODES.has(code)
      ) {
        throw error;
      }
      await sleepFn(delayMs);
    }
  }
}

export interface ChmodBestEffortOptions {
  platform?: NodeJS.Platform;
  chmodFn?: (filePath: string, mode: number) => Promise<void>;
}

/**
 * Apply POSIX file permissions, ignoring unsupported/EPERM chmod errors on Windows
 * while propagating all errors on POSIX platforms.
 */
export async function chmodBestEffortOnWindows(
  filePath: string,
  mode: number,
  options: ChmodBestEffortOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const chmodFn = options.chmodFn ?? fs.chmod;
  try {
    await chmodFn(filePath, mode);
  } catch (error: unknown) {
    if (platform === "win32") {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (typeof code === "string" && IGNORED_WIN32_CHMOD_CODES.has(code)) {
        return;
      }
    }
    throw error;
  }
}
