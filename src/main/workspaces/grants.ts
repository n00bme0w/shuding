import { dialog } from 'electron';
import { realpath, stat } from 'node:fs/promises';
import { workbenchWindows } from '../../infrastructure/electron/identities';

class WorkspaceGrantService {
  private grants = new Map<string, { ownerId: number; scope: string; directory: string }>();
  async select(ownerId: number, scope: string, taskId: string) {
    const owner = workbenchWindows().find(window => window.webContents.id === ownerId);
    if (!owner) throw new Error('工作区窗口已关闭');
    const selection = await dialog.showOpenDialog(owner, { title: '选择 Codex 工作区', properties: ['openDirectory'] });
    if (owner.isDestroyed() || selection.canceled || !selection.filePaths[0]) return null;
    const directory = await realpath(selection.filePaths[0]);
    if (!(await stat(directory)).isDirectory()) throw new Error('Selected workspace is not a directory');
    this.grants.set(taskId, { ownerId, scope, directory }); return directory;
  }
  async consume(ownerId: number, taskId: string, expectedPath?: string) {
    const grant = this.grants.get(taskId);
    if (!grant || grant.ownerId !== ownerId || grant.directory !== expectedPath) throw new Error('工作区授权已失效，请重新选择');
    this.grants.delete(taskId);
    if (await realpath(grant.directory) !== grant.directory || !(await stat(grant.directory)).isDirectory()) throw new Error('Workspace changed after approval');
    return grant.directory;
  }
  revokeScope(scope: string) { for (const [id, grant] of this.grants) if (grant.scope === scope) this.grants.delete(id); }
}
export const workspaceGrants = new WorkspaceGrantService();
