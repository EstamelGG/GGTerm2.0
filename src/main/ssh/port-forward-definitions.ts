import { z } from 'zod'
import { PORT_FORWARD_NAME_MAX_LENGTH } from '@shared/port-forward'
import type { PortForwardRecord } from '@shared/types'

export function listEnabledForwards(rules: PortForwardRecord[], hostId?: string) {
  return rules.filter(rule => rule.status !== 'stopped' && (!hostId || rule.hostId === hostId))
}

// The Agent and MCP Gateway add their own SSH options and authorization requirements.
const forwardId = z.string().min(1)
const ruleName = z.string().trim().max(PORT_FORWARD_NAME_MAX_LENGTH)

export const portForwardDefinitions = {
  list_port_forwards: {
    description:
      'List starting, active and failed TCP port forwarding rules. Disabled rules are hidden. Pass hostId to filter by host.',
    inputSchema: { hostId: z.string().min(1).optional() }
  },
  create_port_forward: {
    description:
      'Create and save a TCP port forwarding rule on an SSH host. Local forwarding (ssh -L) listens on this computer and connects to the target from the SSH host. Remote forwarding (ssh -R) listens on the SSH host and connects to the target from this computer. Enabled rules are retried on app restart. Use the app to disable a rule while keeping it saved.',
    inputSchema: {
      hostId: z.string().min(1).describe('SSH host ID that carries the tunnel.'),
      name: ruleName.optional().describe('Optional short name describing what the mapping is used for.'),
      direction: z.enum(['local', 'remote']).describe('local = ssh -L, remote = ssh -R.'),
      bindAddress: z.string().trim().min(1).max(255).optional().describe(
        'Listener address (default 127.0.0.1). Expose a listener beyond loopback only when explicitly requested.'
      ),
      bindPort: z.number().int().min(1).max(65535).describe('Listener port.'),
      targetHost: z.string().trim().min(1).max(255).describe(
        'Target host resolved from the side that receives the forwarded connection.'
      ),
      targetPort: z.number().int().min(1).max(65535).describe('Target port.')
    }
  },
  update_port_forward: {
    description:
      'Rename a saved TCP port forwarding rule without restarting the tunnel or changing its enabled state.',
    inputSchema: {
      forwardId,
      name: ruleName.describe('New rule name. Pass an empty string to clear the name.')
    }
  },
  close_port_forward: {
    description:
      'Stop the TCP tunnel and permanently delete its saved rule by forwardId. It will not return on app restart. To temporarily disable a rule and keep it, use the app instead.',
    inputSchema: { forwardId }
  }
}
