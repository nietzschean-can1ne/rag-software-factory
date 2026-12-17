import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AgentError,
  checkOllama,
  insideRoot,
  ollamaUrl,
  parseTextToolCalls,
  runAgent,
} from "../factory-runtime/agent.ts";
import { runChecks } from "../factory-runtime/checks.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

/** A fake Ollama: /api/tags lists models, /api/chat returns the scripted replies in order. */
interface Reply {
  content?: string;
  tool_calls?: { function: { name: string; arguments: unknown } }[];
  prompt_eval_count?: number;
  eval_count?: number;
}

let server: Server | undefined;
afterEach(() => server?.close());

async function fakeOllama(models: string[], replies: Reply[]) {
  const chats: {
    messages: { role: string; content: string }[];
    options: { num_ctx: number; temperature?: number };
    tools: { function: { name: string } }[];
  }[] = [];
  server = createServer((req, res) => {
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const sent = JSON.parse(body);
      chats.push(sent);
      const next = replies[chats.length - 1] ?? { content: "done" };
      res.end(
        JSON.stringify({
          message: { role: "assistant", content: next.content ?? "", tool_calls: next.tool_calls },
          prompt_eval_count: next.prompt_eval_count ?? 0,
          eval_count: next.eval_count ?? 0,
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { host: `http://127.0.0.1:${port}`, chats };
}

const call = (name: string, args: unknown) => ({ function: { name, arguments: args } });

function options(host: string, extra: Partial<Parameters<typeof runAgent>[0]> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "factory-agent-"));
  writeFileSync(join(cwd, "a.txt"), "hello from a");
  const lines: string[] = [];
  return {
    lines,
    cwd,
    options: {
      host,
      model: "qwen2.5-coder:14b",
      prompt: "Do the task.",
      cwd,
      env: { PATH: process.env.PATH },
      timeoutMs: 20_000,
      log: (line: string) => lines.push(line),
      testCommand: "node -e \"console.log('3 tests passed')\"",
      ...extra,
    },
  };
}

describe("a tool call with an escape JSON does not know", () => {
  it("is still read, keeping the stray backslash", () => {
    const backslash = "\\";
    const backtick = "`";
    // JSON text: {"name":"write_file","arguments":{"path":"a.ts","content":"\`hi\` and \n"}}
    const content = `${backslash}${backtick}hi${backslash}${backtick} and ${backslash}n`;
    const text = `{"name":"write_file","arguments":{"path":"a.ts","content":"${content}"}}`;
    expect(parseTextToolCalls(text)).toEqual([
      {
        name: "write_file",
        args: { path: "a.ts", content: `${backslash}${backtick}hi${backslash}${backtick} and \n` },
      },
    ]);
  });
});

describe("read before edit", () => {
  const edit = { path: "a.txt", old_text: "hello", new_text: "bye" };

  async function run(replies: Reply[]) {
    const { host, chats } = await fakeOllama(["qwen2.5-coder:14b"], replies);
    const made = options(host);
    await runAgent(made.options);
    const tools = chats
      .at(-1)
      ?.messages.filter((m) => m.role === "tool")
      .map((m) => m.content);
    return { tools: tools ?? [], text: readFileSync(join(made.cwd, "a.txt"), "utf8") };
  }

  it("refuses an edit to an unread file and answers with the file's content", async () => {
    const { tools, text } = await run([
      { tool_calls: [call("edit_file", edit)] },
      { content: "done" },
    ]);
    expect(tools[0]).toContain("must read a.txt before you edit it");
    expect(tools[0]).toContain("hello from a");
    expect(text).toBe("hello from a");
  });

  it("lets the same edit through after the refusal", async () => {
    const { tools, text } = await run([
      { tool_calls: [call("edit_file", edit)] },
      { tool_calls: [call("edit_file", edit)] },
      { content: "done" },
    ]);
    expect(tools[1]).toContain("Edited a.txt");
    expect(text).toBe("bye from a");
  });

  it("does not refuse an edit to a file that was read first", async () => {
    const { tools, text } = await run([
      { tool_calls: [call("read_file", { path: "a.txt" })] },
      { tool_calls: [call("edit_file", edit)] },
      { content: "done" },
    ]);
    expect(tools.join("\n")).not.toContain("must read");
    expect(text).toBe("bye from a");
  });

  it("counts a file the agent wrote itself as read", async () => {
    const { tools } = await run([
      { tool_calls: [call("write_file", { path: "new.txt", content: "one" })] },
      { tool_calls: [call("edit_file", { path: "new.txt", old_text: "one", new_text: "two" })] },
      { content: "done" },
    ]);
    expect(tools.join("\n")).not.toContain("must read");
    expect(tools[1]).toContain("Edited new.txt");
  });
});

describe("edit_file", () => {
  async function runEdit(
    file: string,
    args: Record<string, unknown>,
    extra: Partial<Parameters<typeof runAgent>[0]> = {},
  ) {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      // The file is read first: an edit to an unread file is refused (read-before-edit).
      [
        { tool_calls: [call("read_file", { path: "f.ts" })] },
        { tool_calls: [call("edit_file", args)] },
        { content: "done" },
      ],
    );
    const made = options(host, extra);
    writeFileSync(join(made.cwd, "f.ts"), file);
    await runAgent(made.options);
    return { cwd: made.cwd, result: chats[2]?.messages.at(-1)?.content ?? "" };
  }

  it("replaces the one place old_text matches and leaves the rest alone", async () => {
    const { cwd, result } = await runEdit("a\nconst x = 1;\nb\n", {
      path: "f.ts",
      old_text: "const x = 1;",
      new_text: "const x = $& 2;",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe("a\nconst x = $& 2;\nb\n");
    expect(result).toContain("Edited f.ts");
  });

  it("changes nothing and says so when old_text is not found", async () => {
    const { cwd, result } = await runEdit("abc", {
      path: "f.ts",
      old_text: "xyz",
      new_text: "q",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe("abc");
    expect(result).toContain("old_text not found in f.ts; read_file it again");
  });

  it("changes nothing and says so when old_text appears more than once", async () => {
    const { cwd, result } = await runEdit("x = 1;\nx = 1;\nx = 1;\n", {
      path: "f.ts",
      old_text: "x = 1;",
      new_text: "x = 2;",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe("x = 1;\nx = 1;\nx = 1;\n");
    expect(result).toContain("old_text appears 3 times in f.ts; include more surrounding lines");
  });

  it("finds old_text ignoring leading and trailing spaces when there is exactly one such place", async () => {
    const { cwd, result } = await runEdit("a\n    if (x) {\n      go();\n    }\nb\n", {
      path: "f.ts",
      old_text: "if (x) {  \ngo();\n}",
      new_text: "if (y) {\n  stop();\n}",
    });
    // new_text had less indentation than the file's first matched line (4 spaces), so it gains them.
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe(
      "a\n    if (y) {\n      stop();\n    }\nb\n",
    );
    expect(result).toContain("Edited f.ts");
  });

  it("does not re-indent new_text that already has the file's indentation", async () => {
    const { cwd } = await runEdit("a\n  x();\nb\n", {
      path: "f.ts",
      old_text: "x();",
      new_text: "    y();",
    });
    // Exact match first: the text is replaced as given.
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe("a\n      y();\nb\n");
    const fuzzy = await runEdit("a\n  x();\n  z();\nb\n", {
      path: "f.ts",
      old_text: "x();\n z();",
      new_text: "    y();",
    });
    expect(readFileSync(join(fuzzy.cwd, "f.ts"), "utf8")).toBe("a\n    y();\nb\n");
  });

  it("refuses a whitespace-tolerant match that is found in two places", async () => {
    const text = "  go();\nx\n    go();\n";
    const { cwd, result } = await runEdit(text, {
      path: "f.ts",
      old_text: "go();  ",
      new_text: "stop();",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe(text);
    expect(result).toContain("old_text not found in f.ts");
  });

  it("takes back an edit that leaves a .ts file with a syntax error and shows the line", async () => {
    const bad = await runEdit("const a = {\n  b: 1,\n};\n", {
      path: "f.ts",
      old_text: "b: 1,",
      new_text: "b: 1\n  c: 2",
    });
    expect(readFileSync(join(bad.cwd, "f.ts"), "utf8")).toBe("const a = {\n  b: 1,\n};\n");
    expect(bad.result).toContain("syntax error");
    expect(bad.result).toContain("line 3");
    expect(bad.result).toContain("3 > ");
  });

  it("reads new_text that restates a whole block as replacing that block", async () => {
    // The model gives only a block's first line as old_text and writes the whole block, changed.
    const { cwd, result } = await runEdit(
      "export interface A {\n  id: string;\n  score: number;\n}\n\nexport interface B {\n  x: string;\n}\n",
      {
        path: "f.ts",
        old_text: "export interface A {",
        new_text: "export interface A {\n  id: string;\n  score: number;\n  url: string;\n}",
      },
    );
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe(
      "export interface A {\n  id: string;\n  score: number;\n  url: string;\n}\n\nexport interface B {\n  x: string;\n}\n",
    );
    expect(result).toContain("restates the block");
  });

  it("does not read an edit as a restated block when that would drop lines new_text lacks", async () => {
    // `score` is in the file but not in new_text, so replacing down to the `}` would lose it.
    const text = "export interface A {\n  id: string;\n  score: number;\n}\n";
    const { cwd, result } = await runEdit(text, {
      path: "f.ts",
      old_text: "export interface A {",
      new_text: "export interface A {\n  id: string;\n  url: string;\n}",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe(text);
    expect(result).toContain("syntax error");
  });

  it("refuses a second copy of a function and lets the model change the one it has", async () => {
    const file =
      'export function serve(path: string): string {\n  if (path === "/a") {\n    return "a";\n  }\n  return "none";\n}\n';
    const newVersion =
      'export function serve(path: string): string {\n  if (path === "/b") {\n    return "b";\n  }\n  if (path === "/a") {\n    return "a";\n  }\n  return "none";\n}';
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", { path: "f.ts" })] },
        // What run 11 did: the new version added at the end, next to the old one.
        { tool_calls: [call("edit_file", { path: "f.ts", old_text: "", new_text: newVersion })] },
        // What the message then asks for: the first line as old_text, the whole new version.
        {
          tool_calls: [
            call("edit_file", {
              path: "f.ts",
              old_text: "export function serve(path: string): string {",
              new_text: newVersion,
            }),
          ],
        },
        { content: "Done." },
      ],
    );
    const made = options(host);
    writeFileSync(join(made.cwd, "f.ts"), file);
    await runAgent(made.options);
    const tools = chats[3]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[1]).toContain("has already been declared");
    expect(tools?.[1]).toContain("Do not add a second copy");
    expect(tools?.[2]).toContain("restates the block");
    expect(readFileSync(join(made.cwd, "f.ts"), "utf8")).toBe(`${newVersion}\n`);
  });

  it("lets an edit through when the file did not parse before (it may be a repair)", async () => {
    const { cwd } = await runEdit("const a = {\n", {
      path: "f.ts",
      old_text: "{\n",
      new_text: "{\n" + "  b: 1,\n",
    });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toContain("b: 1");
  });

  it("adds new_text at the end of the file when old_text is empty", async () => {
    const { cwd } = await runEdit("a\nb", { path: "f.ts", old_text: "", new_text: "c\n" });
    expect(readFileSync(join(cwd, "f.ts"), "utf8")).toBe("a\nb\nc\n");
  });

  it("names the line of old_text that is not in the file", async () => {
    const { result } = await runEdit("a\napp.get('/x');\nb\n", {
      path: "f.ts",
      old_text: "a\n  app.post('/x');",
      new_text: "c",
    });
    expect(result).toContain("This line is not in the file: \"app.post('/x');\"");
    expect(result).toContain("The closest place in the file is:\na\napp.get('/x');\nb");
    expect(result).toContain("Tip: use ONE line");
    expect(result).toContain(
      "Try this as old_text (one line, copied from the file): \"app.get('/x');\"",
    );
  });

  it("refuses paths outside the folder and inside .git, and does not count them as saved", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("edit_file", { path: "../a.txt", old_text: "a", new_text: "b" })] },
        { tool_calls: [call("edit_file", { path: ".git/config", old_text: "a", new_text: "b" })] },
        { content: "done" },
        { content: "done again" },
      ],
    );
    await runAgent(options(host, { mustWriteFile: true }).options);
    expect(chats[1]?.messages.at(-1)?.content).toContain("outside the repository folder");
    expect(chats[2]?.messages.at(-1)?.content).toContain(".git folder is off limits");
    expect(chats).toHaveLength(4);
  });

  it("counts as a saved file for a stage that must save one", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", { path: "a.txt" })] },
        { tool_calls: [call("edit_file", { path: "a.txt", old_text: "hello", new_text: "bye" })] },
        { content: "ok" },
      ],
    );
    const { options: opts, cwd } = options(host, { mustWriteFile: true });
    await runAgent(opts);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("bye from a");
    expect(chats).toHaveLength(3);
  });

  it("is a file change for the files-changed check", async () => {
    const { host } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", { path: "src/a.ts" })] },
        { tool_calls: [call("edit_file", { path: "src/a.ts", old_text: "= 1", new_text: "= 2" })] },
        { content: "done" },
      ],
    );
    const repo = makeTempRepo({ "src/a.ts": "export const a = 1;\n" });
    const ctx = { cwd: repo, issueNumber: 1 } as never;
    const quiet = { emit: () => {}, file: "" } as never;
    expect((await runChecks(["files-changed"], ctx, quiet))[0]?.ok).toBe(false);
    await runAgent({ ...options(host).options, cwd: repo });
    expect((await runChecks(["files-changed"], ctx, quiet))[0]?.ok).toBe(true);
  });

  it("is offered to the model, but not in a read-only stage", async () => {
    const full = await fakeOllama(["qwen2.5-coder:14b"], [{ content: "x" }]);
    await runAgent(options(full.host).options);
    const names = (chat: { tools?: { function: { name: string } }[] } | undefined) =>
      chat?.tools?.map((tool) => tool.function.name) ?? [];
    expect(names(full.chats[0])).toContain("edit_file");
    server?.close();
    const readOnly = await fakeOllama(["qwen2.5-coder:14b"], [{ content: "x" }]);
    await runAgent(options(readOnly.host, { readOnly: true }).options);
    expect(names(readOnly.chats[0])).not.toContain("edit_file");
  });

  it("is read from a text tool call with several lines and a stray backslash", () => {
    const backslash = "\\";
    const backtick = "`";
    // JSON text: {"name":"edit_file","arguments":{"path":"a.ts","old_text":"if (a) {\n  b();\n}","new_text":"if (a) {\n  \`c\`;\n}"}}
    const text =
      '{"name":"edit_file","arguments":{"path":"a.ts","old_text":"if (a) {\\n  b();\\n}",' +
      `"new_text":"if (a) {${backslash}n  ${backslash}${backtick}c${backslash}${backtick};${backslash}n}"}}`;
    expect(parseTextToolCalls(text)).toEqual([
      {
        name: "edit_file",
        args: {
          path: "a.ts",
          old_text: "if (a) {\n  b();\n}",
          new_text: `if (a) {\n  ${backslash}${backtick}c${backslash}${backtick};\n}`,
        },
      },
    ]);
  });
});

describe("a stage that must save a file", () => {
  it("asks once to use write_file when the model only writes code in its answer", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", { path: "a.txt" })] },
        { content: "Here is the new code:\n```ts\nexport const x = 1;\n```" },
        { tool_calls: [call("write_file", { path: "src/x.ts", content: "export const x = 1;" })] },
        { content: "Saved." },
      ],
    );
    const { options: opts, cwd, lines } = options(host, { mustWriteFile: true });
    const result = await runAgent(opts);

    expect(result.message).toBe("Saved.");
    expect(readFileSync(join(cwd, "src/x.ts"), "utf8")).toBe("export const x = 1;");
    const ask = chats[2]?.messages.at(-1);
    expect(ask?.role).toBe("user");
    expect(ask?.content).toContain("write_file");
    expect(lines.join("\n")).toContain("no file was saved; asking once more");
  });

  it("asks only once: a second answer without a file ends the loop", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ content: "code in text" }, { content: "still only text" }],
    );
    const { options: opts } = options(host, { mustWriteFile: true });
    const result = await runAgent(opts);
    expect(result.message).toBe("still only text");
    expect(chats).toHaveLength(2);
  });

  it("does not ask when a file was saved, or when the stage need not save one", async () => {
    const saved = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ tool_calls: [call("write_file", { path: "src/y.ts", content: "y" })] }, { content: "ok" }],
    );
    await runAgent(options(saved.host, { mustWriteFile: true }).options);
    expect(saved.chats).toHaveLength(2);
    server?.close();

    const plain = await fakeOllama(["qwen2.5-coder:14b"], [{ content: "just an answer" }]);
    await runAgent(options(plain.host).options);
    expect(plain.chats).toHaveLength(1);
  });

  it("does not count a failed write_file as a saved file", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("write_file", { path: "../outside.txt", content: "x" })] },
        { content: "done" },
        { content: "done again" },
      ],
    );
    await runAgent(options(host, { mustWriteFile: true }).options);
    expect(chats).toHaveLength(3);
  });
});

describe("the agent loop", () => {
  it("runs tool calls, sends results back, sums tokens and logs each turn", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        {
          tool_calls: [call("read_file", { path: "a.txt" })],
          prompt_eval_count: 100,
          eval_count: 10,
        },
        {
          tool_calls: [
            call("write_file", { path: "src/b.txt", content: "new" }),
            call("run_tests", {}),
          ],
          prompt_eval_count: 150,
          eval_count: 20,
        },
        { content: "All done.", prompt_eval_count: 200, eval_count: 5 },
      ],
    );
    const { options: opts, cwd, lines } = options(host);
    const result = await runAgent(opts);

    expect(result.message).toBe("All done.");
    expect(result.usage).toEqual({ input: 450, output: 35 });
    expect(readFileSync(join(cwd, "src/b.txt"), "utf8")).toBe("new");
    // The model saw the file, then the test output.
    const toolMessages = chats[2]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(toolMessages?.[0]).toBe("hello from a");
    expect(toolMessages?.[1]).toBe("Wrote 3 characters.");
    expect(toolMessages?.[2]).toContain("Tests passed.");
    expect(toolMessages?.[2]).toContain("3 tests passed");
    expect(chats[0]?.options.num_ctx).toBe(16384);
    expect(lines.join("\n")).toContain('tool read_file({"path":"a.txt"}) -> 12 characters');
    expect(lines.join("\n")).toContain("turn 3: 200 tokens in, 5 out, final answer");
  });

  it("refuses a path outside the repository and tells the model", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        {
          tool_calls: [
            call("read_file", { path: "../secret.txt" }),
            call("write_file", { path: "../../evil.txt", content: "x" }),
            call("list_files", { dir: ".git" }),
          ],
        },
        { content: "ok" },
      ],
    );
    const { options: opts, cwd } = options(host);
    await runAgent(opts);
    const results = chats[1]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(results?.[0]).toContain("outside the repository folder");
    expect(results?.[1]).toContain("outside the repository folder");
    expect(results?.[2]).toContain("off limits");
    expect(existsSync(join(cwd, "..", "..", "evil.txt"))).toBe(false);
    expect(() => insideRoot(cwd, "src/ok.ts")).not.toThrow();
  });

  it("stops at the turn limit", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      Array.from({ length: 10 }, () => ({ tool_calls: [call("list_files", { dir: "." })] })),
    );
    const { options: opts } = options(host, { maxTurns: 3 });
    await expect(runAgent(opts)).rejects.toThrow("limit of 3 turns");
    expect(chats).toHaveLength(3);
  });

  it("runs a tool call written as JSON text, and keeps plain text as the answer", async () => {
    const { host } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        {
          content:
            '```json\n{"name": "write_file", "arguments": {"path": "t.txt", "content": "x"}}\n```',
        },
        { content: "I wrote {the file}." },
      ],
    );
    const { options: opts, cwd, lines } = options(host);
    const result = await runAgent(opts);
    expect(readFileSync(join(cwd, "t.txt"), "utf8")).toBe("x");
    expect(result.message).toBe("I wrote {the file}.");
    expect(lines.join("\n")).toContain("(written as text)");
  });

  it("lets a read-only stage look at files but never write them or run the tests", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { content: "", tool_calls: [call("write_file", { path: "t.txt", content: "x" })] },
        { content: "", tool_calls: [call("read_file", { path: "a.txt" })] },
        { content: "Report." },
      ],
    );
    const { options: opts, cwd, lines } = options(host, { readOnly: true });
    await runAgent(opts);
    expect(existsSync(join(cwd, "t.txt"))).toBe(false);
    expect(chats[0]?.tools.map((tool) => tool.function.name)).toEqual(["list_files", "read_file"]);
    expect(lines.join("\n")).toContain('Tool "write_file" is not available in this stage');
    expect(lines.join("\n")).toContain("hello from a");
  });

  it("parses text tool calls only when they are valid calls to a known tool", () => {
    expect(parseTextToolCalls('{"name":"read_file","arguments":"{\\"path\\":\\"a\\"}"}')).toEqual([
      { name: "read_file", args: { path: "a" } },
    ]);
    expect(
      parseTextToolCalls('<tool_call>{"name":"run_tests","arguments":{}}</tool_call>'),
    ).toHaveLength(1);
    // Real qwen2.5-coder output: several calls and comments in one message. Only the first runs.
    expect(
      parseTextToolCalls(
        '{"name": "run_tests", "arguments": {}}\n\n{"name": "read_file", "arguments": {"path": "a"}}\n\n// then fix it',
      ),
    ).toEqual([{ name: "run_tests", args: {} }]);
    expect(parseTextToolCalls('{"name":"rm_rf","arguments":{}}')).toEqual([]);
    expect(parseTextToolCalls("Here is the plan: read a.txt")).toEqual([]);
    expect(parseTextToolCalls('{"answer": 42}')).toEqual([]);
  });

  it("finds a fenced call that comes after a sentence of prose", () => {
    // Real qwen2.5-coder output (issue 22, run 12): read as a final answer three times before this.
    const text =
      "It seems there was an issue with the type definitions. First, let's fix the import issue in `src/server.ts`.\n" +
      '```json\n{ "name": "edit_file", "arguments": { "path": "src/server.ts", "old_text": "", "new_text": "import { getChunk } from \\"./store.ts\\";" } }\n```';
    expect(parseTextToolCalls(text)).toEqual([
      {
        name: "edit_file",
        args: {
          path: "src/server.ts",
          old_text: "",
          new_text: 'import { getChunk } from "./store.ts";',
        },
      },
    ]);
    // The same call with a stray \` in its code (see "a tool call with an escape JSON does not know").
    const withBacktick =
      'Next:\n```json\n{"name":"edit_file","arguments":{"path":"a.ts","old_text":"x","new_text":"\\`y\\`"}}\n```';
    expect(parseTextToolCalls(withBacktick)[0]?.args.new_text).toBe("\\`y\\`");
  });

  it("finds an unfenced call after prose, but leaves JSON that is no call as the final answer", () => {
    expect(
      parseTextToolCalls(
        'Let me look at it first. {"name": "read_file", "arguments": {"path": "a"}} Then fix it.',
      ),
    ).toEqual([{ name: "read_file", args: { path: "a" } }]);
    expect(
      parseTextToolCalls(
        'Done. A source now looks like ```json\n{"name": "menu.md", "url": "/x"}\n```',
      ),
    ).toEqual([]);
  });
});

describe("checkOllama", () => {
  it("passes when the model is pulled", async () => {
    const { host } = await fakeOllama(["qwen2.5-coder:14b", "other:latest"], []);
    await expect(checkOllama(host, "qwen2.5-coder:14b")).resolves.toBeUndefined();
  });

  it("says to pull the model when it is missing", async () => {
    const { host } = await fakeOllama(["other:latest"], []);
    await expect(checkOllama(host, "qwen2.5-coder:14b")).rejects.toThrow(
      "Run: ollama pull qwen2.5-coder:14b",
    );
  });

  it("says to start Ollama when nothing answers", async () => {
    await expect(checkOllama("http://127.0.0.1:1", "qwen2.5-coder:14b")).rejects.toThrow(
      "Start Ollama",
    );
  });

  it("reads OLLAMA_HOST the way people write it", () => {
    expect(ollamaUrl(undefined)).toBe("http://localhost:11434");
    expect(ollamaUrl("box:11434/")).toBe("http://box:11434");
  });
});

describe("choosing the next stage", () => {
  const repair = {
    accepts: (answer: string) => /^NEXT: (a|b)$/m.test(answer),
    ask: "End with exactly one line: NEXT: <one of the allowed stages: a, b>",
  };

  it("asks once more in the same conversation when the answer has no NEXT line", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ content: "ready" }, { content: "NEXT: a" }],
    );
    const { options: opts, lines } = options(host, { repair });
    const result = await runAgent(opts);
    expect(result.message).toBe("NEXT: a");
    expect(chats).toHaveLength(2);
    const second = chats[1]?.messages ?? [];
    expect(second.at(-2)).toMatchObject({ role: "assistant", content: "ready" });
    expect(second.at(-1)).toMatchObject({ role: "user", content: repair.ask });
    // The log shows what the model said.
    expect(lines.join("\n")).toContain("assistant: ready");
  });

  it("asks at most once, then returns the latest answer", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ content: "ready" }, { content: "still no line" }],
    );
    const { options: opts } = options(host, { repair });
    const result = await runAgent(opts);
    expect(result.message).toBe("still no line");
    expect(chats).toHaveLength(2);
  });

  it("does not ask when the answer is already fine", async () => {
    const { host, chats } = await fakeOllama(["qwen2.5-coder:14b"], [{ content: "ok\nNEXT: b" }]);
    const { options: opts } = options(host, { repair });
    expect((await runAgent(opts)).message).toBe("ok\nNEXT: b");
    expect(chats).toHaveLength(1);
  });
});

describe("loop guards", () => {
  it("answers a repeated identical call with a nudge instead of running it again", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("run_tests", {})] },
        { tool_calls: [call("run_tests", {})] },
        { content: "Done." },
      ],
    );
    const { options: opts, lines } = options(host);
    expect((await runAgent(opts)).message).toBe("Done.");
    const tools = chats[2]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[0]).toContain("Tests passed.");
    expect(tools?.[1]).toContain("You already did this exact call");
    expect(lines.join("\n")).toContain("You already did this exact call");
  });

  it("runs failing tests again instead of telling the model to finish", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("run_tests", {})] },
        { tool_calls: [call("read_file", { path: "a.txt" })] },
        { tool_calls: [call("run_tests", {})] },
        { content: "Done." },
      ],
    );
    const { options: opts } = options(host, {
      testCommand: "node -e \"console.log('error TS2304: x');process.exit(1)\"",
    });
    await runAgent(opts);
    const tools = chats[3]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[2]).toContain("error TS2304");
    expect(tools?.[2]).not.toContain("Finish now");
    expect(tools?.[2]).toContain("Fix the errors above with edit_file first");
  });

  it("runs a call again when the earlier identical call failed", async () => {
    const bad = { path: "f.ts", old_text: "  x", new_text: "y" };
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("edit_file", bad)] },
        { tool_calls: [call("edit_file", bad)] },
        { content: "Done." },
      ],
    );
    const made = options(host);
    writeFileSync(join(made.cwd, "f.ts"), "abc");
    await runAgent(made.options);
    const tools = chats[2]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[1]).toContain("old_text not found");
    expect(tools?.[1]).not.toContain("You already did this exact call");
    // The first failure is plain; the identical second one says it failed the same way before.
    expect(tools?.[0]).not.toContain("failed the same way");
    expect(tools?.[1]).toContain("failed the same way");
  });

  it("takes back an edit that brings a file back to how it was and says so", async () => {
    const a = { path: "f.ts", old_text: "one", new_text: "two" };
    const b = { path: "f.ts", old_text: "two", new_text: "one" };
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", { path: "f.ts" })] },
        { tool_calls: [call("edit_file", a)] },
        { tool_calls: [call("edit_file", b)] },
        { content: "Done." },
      ],
    );
    const made = options(host);
    writeFileSync(join(made.cwd, "f.ts"), "one");
    await runAgent(made.options);
    const tools = chats[3]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[2]).toContain("undoing each other");
    // The undoing edit was not kept.
    expect(readFileSync(join(made.cwd, "f.ts"), "utf8")).toBe("two");
  });

  it("lets the model read a file again after a failed edit", async () => {
    const bad = { path: "f.ts", old_text: "  x", new_text: "y" };
    const read = { path: "f.ts" };
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("read_file", read)] },
        { tool_calls: [call("edit_file", bad)] },
        { tool_calls: [call("read_file", read)] },
        { content: "Done." },
      ],
    );
    const made = options(host);
    writeFileSync(join(made.cwd, "f.ts"), "abc");
    await runAgent(made.options);
    const tools = chats[3]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[2]).toBe("abc");
  });

  it("lets the same tests run again after a file was written", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { tool_calls: [call("run_tests", {})] },
        { tool_calls: [call("write_file", { path: "x.txt", content: "1" })] },
        { tool_calls: [call("run_tests", {})] },
        { content: "Done." },
      ],
    );
    const { options: opts } = options(host);
    await runAgent(opts);
    const tools = chats[3]?.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools?.[2]).toContain("Tests passed.");
  });

  it("gives run_tests the failing lines without warning noise", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ tool_calls: [call("run_tests", {})] }, { content: "Done." }],
    );
    const { options: opts } = options(host, {
      testCommand:
        "node -e \"console.log('WARN lance noise');console.log('FAIL issue-22 shows hours');console.log('AssertionError: expected x to contain hours');process.exit(1)\"",
    });
    await runAgent(opts);
    const result = chats[1]?.messages.find((m) => m.role === "tool")?.content ?? "";
    expect(result).toContain("Tests failed.");
    expect(result).toContain("FAIL issue-22 shows hours");
    expect(result).toContain("AssertionError");
    expect(result).not.toContain("WARN");
  });

  it("formats the worktree before run_tests when the stage asks for it", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ tool_calls: [call("run_tests", {})] }, { content: "Done." }],
    );
    // The "formatter" writes a file; the "tests" pass only when that file is already there.
    const { options: opts } = options(host, {
      formatCommand: "node -e \"require('node:fs').writeFileSync('formatted.txt', 'yes')\"",
      testCommand:
        "node -e \"process.exit(require('node:fs').existsSync('formatted.txt') ? 0 : 1)\"",
    });
    await runAgent(opts);
    const result = chats[1]?.messages.find((m) => m.role === "tool")?.content ?? "";
    expect(result).toContain("Tests passed.");
  });
});

describe("the final check (compile errors handed back to the model)", () => {
  it("gives the problems to the model, which fixes them in the same conversation", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ content: "Wrote it." }, { content: "Fixed it." }],
    );
    const problems = ["t.ts(1,1): error TS2307: Cannot find module './x'", null];
    const { options: opts } = options(host, { finalCheck: async () => problems.shift() ?? null });
    const result = await runAgent(opts);
    expect(result.message).toBe("Fixed it.");
    expect(chats).toHaveLength(2);
    expect(chats[1]?.messages.at(-1)?.content).toContain("TS2307");
  });

  it("stops after two repairs with an error that lists the problems", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ content: "a" }, { content: "b" }, { content: "c" }, { content: "d" }],
    );
    const { options: opts } = options(host, {
      finalCheck: async () => "t.ts(1,1): error TS2307: Cannot find module './x'",
    });
    await expect(runAgent(opts)).rejects.toThrow(
      /still has problems after 2 repairs:\nt\.ts\(1,1\): error TS2307/,
    );
    expect(chats).toHaveLength(3);
  });
});

describe("the request sent to Ollama", () => {
  it("asks at temperature 0 on every chat request", async () => {
    const { host, chats } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [{ tool_calls: [call("read_file", { path: "a.txt" })] }, { content: "done" }],
    );
    await runAgent(options(host).options);
    expect(chats).toHaveLength(2);
    for (const chat of chats) expect(chat.options.temperature).toBe(0);
  });
});

describe("a final check that never passes", () => {
  it("counts two repairs, then says it gives up, and keeps the tokens and the problems", async () => {
    const { host } = await fakeOllama(
      ["qwen2.5-coder:14b"],
      [
        { content: "one", prompt_eval_count: 100, eval_count: 10 },
        { content: "two", prompt_eval_count: 200, eval_count: 20 },
        { content: "three", prompt_eval_count: 300, eval_count: 30 },
      ],
    );
    const { options: opts, lines } = options(host, { finalCheck: async () => "error TS1: bad" });
    const failure = await runAgent(opts).catch((error: unknown) => error);

    const log = lines.join("\n");
    expect(log).toContain("repair 1 of 2");
    expect(log).toContain("repair 2 of 2");
    expect(log).toContain("giving up");
    expect(log).not.toContain("repair 3 of 2");
    expect(failure).toBeInstanceOf(AgentError);
    const error = failure as AgentError;
    expect(error.message).toContain("still has problems after 2 repairs");
    expect(error.problems).toBe("error TS1: bad");
    expect(error.usage).toEqual({ input: 600, output: 60 });
  });

  it("keeps the tokens when the model server fails later", async () => {
    server = createServer((_req, res) => {
      res.statusCode = 500;
      res.end("boom");
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const failure = await runAgent(options(host).options).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AgentError);
    expect((failure as AgentError).message).toContain("HTTP 500");
    expect((failure as AgentError).usage).toEqual({ input: 0, output: 0 });
  });
});
