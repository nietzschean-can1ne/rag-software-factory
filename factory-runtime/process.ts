import { spawn, spawnSync } from "node:child_process";

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when the time limit ended the process. */
  timedOut: boolean;
  /** True when `stopWhen` ended the process. */
  stopped: boolean;
}

/** Stops a process and everything it started (an agent program starts shells, test runs and more). */
export function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    // A negative pid is the whole process group; the child was started as its leader (detached).
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Runs one program with `input` on its standard input and waits for it to end. After `timeoutMs`
 * the whole process tree is killed and the result says `timedOut`. Rejects when the program cannot
 * be started.
 */
export function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    input: string;
    timeoutMs: number;
    /** On Windows the agent programs are .cmd files, which only start through a shell. */
    shell?: boolean;
    /** Checked on every piece of output; when it returns true the process tree is killed early. */
    stopWhen?: (stdout: string, stderr: string) => boolean;
  },
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: options.shell,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stopped = false;
    const checkStop = () => {
      if (stopped || !options.stopWhen?.(stdout, stderr)) return;
      stopped = true;
      if (child.pid !== undefined) killTree(child.pid);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killTree(child.pid);
    }, options.timeoutMs);
    child.stdout.on("data", (part) => {
      stdout += part;
      checkStop();
    });
    child.stderr.on("data", (part) => {
      stderr += part;
      checkStop();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, stopped });
    });
    // The program may exit (or be killed) before it reads its input.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
  });
}
