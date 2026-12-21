import assert from 'node:assert/strict'
import test from 'node:test'
import { getCertificateTrustHost } from '../src/shared/certificate-trust.ts'

test('certificate trust matches the same host across HTTPS, WebSocket schemes, and ports', () => {
  assert.equal(getCertificateTrustHost('https://192.168.169.103/ui/'), '192.168.169.103')
  assert.equal(getCertificateTrustHost('wss://192.168.169.103:9443/ticket/abc'), '192.168.169.103')
  assert.equal(getCertificateTrustHost('wss://192.168.169.103/webmks/session'), '192.168.169.103')
  assert.equal(getCertificateTrustHost('ESXi.Example.COM:9443'), 'esxi.example.com')
  assert.equal(getCertificateTrustHost('wss://[::1]:9443/console'), '[::1]')
})

test('invalid or empty certificate hosts are ignored', () => {
  assert.equal(getCertificateTrustHost(''), null)
  assert.equal(getCertificateTrustHost('   '), null)
  assert.equal(getCertificateTrustHost('https://'), null)
})
