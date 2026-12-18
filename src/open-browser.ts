import { spawn } from "node:child_process";

/** Opens a URL (Uniform Resource Locator) or file in the default browser; prints a hint if that is not possible. */
export function openBrowser(url: string): void {
  // On Windows, rundll32 avoids cmd.exe so characters like `&`, `|`, `^` and `%` in paths are never treated as shell operators.
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () =>
    console.log(`(Could not open a browser automatically. Open ${url} yourself.)`),
  );
  child.unref();
}
