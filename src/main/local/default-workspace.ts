import {
  getSessionWorkspaceDir,
  removeSessionResourceDir
} from './resource-library'

export function getSessionTempDir(threadId: string): string {
  return getSessionWorkspaceDir(threadId)
}

export function removeSessionTempDir(threadId: string): void {
  removeSessionResourceDir(threadId)
}
