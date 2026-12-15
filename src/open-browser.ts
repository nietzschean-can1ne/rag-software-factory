import { spawn } from "node:child_process";

/** Opens a URL or file in the default browser; prints a hint if that is not possible. */
export function openBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () =>
    console.log(`(Could not open a browser automatically. Open ${url} yourself.)`),
  );
  child.unref();
}
