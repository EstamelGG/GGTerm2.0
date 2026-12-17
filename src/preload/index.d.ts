import type { GGTermBridgeAPI } from '@shared/ipc'

declare global {
  interface Window {
    ggterm?: GGTermBridgeAPI
  }
}

export {}
