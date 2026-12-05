import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
type Request = { taskId: string; scope: string; workspacePath: string; goal: string; isCancelled?: () => boolean };
const truncate = (value: string, max: number) => value.length <= max ? value : value.slice(0, max) + '\n[truncated]';
export function decodeCodexOutput(output: string) {
  const messages: string[] = [];
  for (const line of output.split('\n')) {
    try { const event = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string } }; if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) messages.push(event.item.text); } catch { /* CLI diagnostics are not JSON events. */ }
  }
  return messages.at(-1) ?? truncate(output.trim(), 6000);
}
class CodexExecutionService {
  private processes = new Map<string, { scope: string; child: ChildProcessWithoutNullStreams; killTimer?: ReturnType<typeof setTimeout> }>();
  async run(request: Request) {
    const canonical = await realpath(request.workspacePath);
    if (request.isCancelled?.()) throw new Error('任务已取消');
    if (canonical !== request.workspacePath || !(await stat(canonical)).isDirectory()) throw new Error('Workspace changed after approval');
    if (this.processes.has(request.taskId)) throw new Error('该任务正在执行');
    if (request.isCancelled?.()) throw new Error('任务已取消');
    const prompt = `Implement the user's task in this workspace only.\n\nTask: ${request.goal}\n\nBefore making changes, inspect existing conventions. Create or update the appropriate project files, add focused tests, and run the relevant tests. Do not access or modify paths outside the selected workspace. Do not use dangerous commands or install dependencies without explaining that they are needed. In your final response, list files changed, tests run and results, mathematical or domain assumptions not encoded by the implementation, and remaining work.`;
    const child = spawn('codex', ['exec', '--sandbox', 'workspace-write', '--cd', canonical, '--skip-git-repo-check', '--ephemeral', '--json', '-'], { cwd: canonical, stdio: 'pipe', windowsHide: true });
    const running = { scope: request.scope, child } as { scope: string; child: ChildProcessWithoutNullStreams; killTimer?: ReturnType<typeof setTimeout> };
    this.processes.set(request.taskId, running);
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout = truncate(stdout + chunk.toString(), 40000); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = truncate(stderr + chunk.toString(), 8000); });
    try {
      const code = await new Promise<number>((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code ?? 1)); child.stdin.on('error', error => { if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(error); }); child.stdin.end(prompt); });
      if (code !== 0) throw new Error(stderr || `Codex exited with code ${code}`);
      return decodeCodexOutput(stdout);
    } finally { clearTimeout(running.killTimer); this.processes.delete(request.taskId); }
  }
  cancelScope(scope: string) {
    for (const running of this.processes.values()) if (running.scope === scope) { running.child.kill('SIGTERM'); running.killTimer ??= setTimeout(() => { if (running.child.exitCode === null) running.child.kill('SIGKILL'); }, 3000); }
  }
}
export const codexExecution = new CodexExecutionService();
