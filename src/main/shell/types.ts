export interface ShellSessionOutput {
  output: string
  closed: boolean
}

export interface ManagedShellSession {
  readonly id: string
  readonly kind: 'local' | 'remote'
  readonly hostId: string
  readonly hostAlias: string
  readonly label: string
  readonly cwd?: string
  readonly createdAt: number
  readonly ownerThreadId?: string
  write(data: string, waitMs?: number, maxChars?: number): Promise<ShellSessionOutput>
  read(waitMs?: number, maxChars?: number): Promise<ShellSessionOutput>
  interrupt(waitMs?: number, maxChars?: number): Promise<ShellSessionOutput>
  resize(cols: number, rows: number): void
  close(): void
  isClosed(): boolean
}
