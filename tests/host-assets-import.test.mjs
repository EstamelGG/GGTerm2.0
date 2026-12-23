import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { loadModules } from './load-modules.mjs'

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

async function loadImporter(t) {
  const load = await loadModules(t)
  const encryption = await load('/src/main/local/host-assets-export.ts')
  const importer = await load('/src/main/local/host-assets-import.ts')
  const { GGTermDatabase } = await load('/src/main/db/database.ts')
  const { createFolderRecord, createHostRecord } = await load('/src/shared/records.ts')
  const { getBridge } = await load('/src/renderer/src/state/bridge.ts')
  return { encryption, importer, GGTermDatabase, createFolderRecord, createHostRecord, getBridge }
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeAssetFile(dir, encryption, payload, password, name = 'assets.ggterm') {
  const filePath = join(dir, name)
  const encrypted = encryption.createEncryptedHostAssetsFile(payload, password)
  writeFileSync(filePath, JSON.stringify(encrypted, null, 2), 'utf8')
  return filePath
}

function fullPayload(encryption) {
  return {
    formatVersion: encryption.HOST_ASSETS_EXPORT_VERSION,
    exportedAt: '2026-12-22T10:00:00.000Z',
    appVersion: '2.0.0',
    folders: [
      { id: 'folder-prod', name: '生产', parentId: null, createdAt: 10, updatedAt: 20 },
      {
        id: 'folder-web',
        name: 'Web',
        parentId: 'folder-prod',
        createdAt: 11,
        updatedAt: 21
      },
      { id: 'folder-ops', name: '运维', parentId: null, createdAt: 12, updatedAt: 22 }
    ],
    hosts: [
      {
        id: 'host-jump',
        alias: '堡垒机',
        hostname: '10.0.0.1',
        port: 2222,
        username: 'ops',
        folderId: 'folder-prod',
        authMethod: 'key',
        accounts: [
          {
            id: 'acc-jump',
            label: '运维密钥',
            username: 'ops',
            authMethod: 'key',
            privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nKEY-SENTINEL\n-----END OPENSSH PRIVATE KEY-----',
            isDefault: true
          }
        ],
        addresses: [
          { id: 'addr-jump', label: '内网', hostname: '10.0.0.1', port: 2222, isDefault: true }
        ],
        isPinned: false,
        activeSubAgentCount: 0,
        lastUsedAt: 100,
        createdAt: 100,
        updatedAt: 200
      },
      {
        id: 'host-target',
        alias: 'prod-01',
        hostname: '10.0.0.2',
        port: 2200,
        username: 'deploy',
        folderId: 'folder-web',
        notes: '核心业务主机',
        authMethod: 'password',
        accounts: [
          {
            id: 'acc-main',
            label: '默认账号',
            username: 'deploy',
            authMethod: 'password',
            password: 'super-secret-password',
            isDefault: true
          },
          {
            id: 'acc-root',
            username: 'root',
            authMethod: 'key',
            privateKeyPath: '~/.ssh/id_rsa',
            privateKey: 'PRIVATE-KEY-SENTINEL',
            isDefault: false
          }
        ],
        addresses: [
          { id: 'addr-main', hostname: '10.0.0.2', port: 2200, isDefault: true },
          {
            id: 'addr-backup',
            label: '备用',
            hostname: '10.0.0.3',
            port: 22,
            isDefault: false
          }
        ],
        jumpChains: [
          {
            id: 'chain-main',
            name: '经堡垒机',
            addressId: 'addr-main',
            hopHostIds: ['host-jump'],
            isDefault: true
          }
        ],
        isPinned: true,
        activeSubAgentCount: 0,
        lastUsedAt: 300,
        createdAt: 111,
        updatedAt: 222
      }
    ],
    projects: [
      {
        id: 'proj-core',
        name: '核心业务',
        prompt: '维护核心业务',
        customCommands: [
          {
            id: 'cmd-deploy-web',
            command: 'deploy_web',
            description: '部署 Web 服务',
            prompt: '发布 Web 服务并验证健康状态'
          }
        ],
        localDirs: ['D:/work/core'],
        localFiles: ['D:/work/readme.md'],
        hostIds: ['host-target', 'host-jump'],
        hostAccountScope: {
          'host-target': ['acc-main', 'acc-root'],
          'host-jump': ['acc-jump']
        },
        isPinned: true,
        isArchived: false,
        activeSubAgentCount: 0,
        createdAt: 333,
        updatedAt: 444
      }
    ]
  }
}

test('encrypted asset import round-trips hosts, folders, projects and credentials', async t => {
  const { encryption, importer, GGTermDatabase } = await loadImporter(t)
  const dir = tempDir(t, 'ggterm-encrypted-import-')
  const payload = fullPayload(encryption)
  const filePath = writeAssetFile(dir, encryption, payload, 'correct horse 电池')

  const parsed = importer.readEncryptedHostAssetsFile(filePath, 'correct horse 电池')
  assert.deepEqual(parsed.warnings, [])

  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const result = db.importEncryptedHostAssets(parsed.payload)
  assert.equal(result.ok, true)
  assert.equal(result.importedHosts, 2)
  assert.equal(result.importedFolders, 3)
  assert.equal(result.importedProjects, 1)
  assert.equal(result.importedCredentialHosts, 2)
  assert.deepEqual(result.warnings, [])

  const folders = db.listFolders()
  const hosts = db.listHosts()
  const projects = db.listProjects()
  assert.equal(folders.length, 3)
  assert.equal(hosts.length, 2)
  assert.equal(projects.length, 1)

  for (const record of [...folders, ...hosts, ...projects]) {
    assert.match(record.id, UUID_PATTERN)
    assert.ok(!record.id.startsWith('folder-'))
    assert.ok(!record.id.startsWith('host-'))
    assert.ok(!record.id.startsWith('proj-'))
  }

  const prod = folders.find(folder => folder.name === '生产')
  const web = folders.find(folder => folder.name === 'Web')
  const ops = folders.find(folder => folder.name === '运维')
  assert.ok(prod && web && ops)
  assert.equal(prod.parentId, null)
  assert.equal(web.parentId, prod.id)
  assert.equal(ops.parentId, null)

  const jump = hosts.find(host => host.alias === '堡垒机')
  const target = hosts.find(host => host.alias === 'prod-01')
  assert.ok(jump && target)
  assert.equal(jump.folderId, prod.id)
  assert.equal(jump.hostname, '10.0.0.1')
  assert.equal(jump.port, 2222)
  assert.equal(jump.username, 'ops')
  assert.equal(jump.authMethod, 'key')
  assert.equal(jump.lastUsedAt, 100)
  assert.equal(jump.createdAt, 100)
  assert.equal(jump.updatedAt, 200)
  assert.match(jump.accounts[0].id, UUID_PATTERN)
  assert.equal(jump.accounts[0].label, '运维密钥')
  assert.equal(jump.accounts[0].privateKey, payload.hosts[0].accounts[0].privateKey)

  assert.equal(target.folderId, web.id)
  assert.equal(target.hostname, '10.0.0.2')
  assert.equal(target.port, 2200)
  assert.equal(target.username, 'deploy')
  assert.equal(target.notes, '核心业务主机')
  assert.equal(target.authMethod, 'password')
  assert.equal(target.isPinned, true)
  assert.equal(target.createdAt, 111)
  assert.equal(target.updatedAt, 222)
  assert.equal(target.accounts.length, 2)
  const mainAccount = target.accounts.find(account => account.label === '默认账号')
  const rootAccount = target.accounts.find(account => account.username === 'root')
  assert.ok(mainAccount && rootAccount)
  assert.equal(mainAccount.password, 'super-secret-password')
  assert.equal(mainAccount.isDefault, true)
  assert.equal(rootAccount.privateKeyPath, '~/.ssh/id_rsa')
  assert.equal(rootAccount.privateKey, 'PRIVATE-KEY-SENTINEL')
  assert.equal(rootAccount.isDefault, false)
  assert.match(rootAccount.id, UUID_PATTERN)
  assert.notEqual(rootAccount.id, 'acc-root')

  const mainAddress = target.addresses.find(address => address.label === undefined)
  const backupAddress = target.addresses.find(address => address.label === '备用')
  assert.ok(mainAddress && backupAddress)
  assert.equal(mainAddress.hostname, '10.0.0.2')
  assert.equal(mainAddress.port, 2200)
  assert.equal(mainAddress.isDefault, true)
  assert.equal(backupAddress.hostname, '10.0.0.3')
  assert.equal(backupAddress.isDefault, false)
  assert.match(mainAddress.id, UUID_PATTERN)
  assert.equal(target.jumpChains.length, 1)
  assert.equal(target.jumpChains[0].name, '经堡垒机')
  assert.equal(target.jumpChains[0].addressId, mainAddress.id)
  assert.deepEqual(target.jumpChains[0].hopHostIds, [jump.id])
  assert.equal(target.jumpChains[0].isDefault, true)
  assert.match(target.jumpChains[0].id, UUID_PATTERN)

  const project = projects[0]
  assert.equal(project.name, '核心业务')
  assert.equal(project.prompt, '维护核心业务')
  assert.deepEqual(project.customCommands, [
    {
      id: 'cmd-deploy-web',
      command: 'deploy_web',
      description: '部署 Web 服务',
      prompt: '发布 Web 服务并验证健康状态'
    }
  ])
  assert.deepEqual(project.localDirs, ['D:/work/core'])
  assert.deepEqual(project.localFiles, ['D:/work/readme.md'])
  assert.deepEqual(project.hostIds, [target.id, jump.id])
  assert.equal(project.isPinned, true)
  assert.equal(project.createdAt, 333)
  assert.equal(project.updatedAt, 444)
  assert.deepEqual(project.hostAccountScope, {
    [target.id]: [mainAccount.id, rootAccount.id],
    [jump.id]: [jump.accounts[0].id]
  })
  assert.equal(db.listThreads().length, 0)
})

test('import auto-numbers duplicate host names and sibling folder names', async t => {
  const { encryption, importer, GGTermDatabase, createFolderRecord, createHostRecord } =
    await loadImporter(t)
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  db.insertFolder(createFolderRecord('existing-folder', { name: 'Ops', parentId: null }))
  db.insertHost(
    createHostRecord('existing-host', {
      alias: 'Web',
      hostname: '10.9.9.9',
      port: 22,
      username: 'root',
      authMethod: 'password',
      folderId: null
    })
  )

  const payload = {
    formatVersion: encryption.HOST_ASSETS_EXPORT_VERSION,
    exportedAt: '2026-12-22T10:00:00.000Z',
    appVersion: '2.0.0',
    folders: [
      { id: 'g1', name: 'ops', parentId: null, createdAt: 1, updatedAt: 2 },
      { id: 'g2', name: 'Ops', parentId: null, createdAt: 1, updatedAt: 2 },
      { id: 'g3', name: 'Prod', parentId: 'g1', createdAt: 1, updatedAt: 2 },
      { id: 'g4', name: 'prod', parentId: 'g1', createdAt: 1, updatedAt: 2 },
      { id: 'g5', name: 'Prod', parentId: 'g2', createdAt: 1, updatedAt: 2 }
    ],
    hosts: [
      { id: 'h1', alias: 'web', hostname: '10.0.0.1', port: 22, username: 'root', folderId: 'g3', authMethod: 'password', isPinned: false, activeSubAgentCount: 0, lastUsedAt: 1, createdAt: 1, updatedAt: 2 },
      { id: 'h2', alias: 'Web', hostname: '10.0.0.2', port: 22, username: 'root', folderId: 'g4', authMethod: 'password', isPinned: false, activeSubAgentCount: 0, lastUsedAt: 1, createdAt: 1, updatedAt: 2 },
      { id: 'h3', alias: 'Api', hostname: '10.0.0.3', port: 22, username: 'root', folderId: 'g5', authMethod: 'password', isPinned: false, activeSubAgentCount: 0, lastUsedAt: 1, createdAt: 1, updatedAt: 2 }
    ],
    projects: []
  }

  const result = db.importEncryptedHostAssets(importer.parseHostAssetsExportPayload(payload).payload)
  assert.equal(result.ok, true)
  assert.equal(result.importedFolders, 5)
  assert.equal(result.importedHosts, 3)
  assert.match(result.warnings.join('\n'), /2 台主机、3 个目录.*追加编号/)

  const folders = db.listFolders()
  const byName = (name, parentId) =>
    folders.find(folder => folder.name === name && folder.parentId === parentId)
  const existingRoot = folders.find(folder => folder.id === 'existing-folder')
  const importedRoot1 = byName('ops(1)', null)
  const importedRoot2 = byName('Ops(2)', null)
  assert.ok(existingRoot && importedRoot1 && importedRoot2)
  assert.equal(byName('Prod', importedRoot1.id)?.name, 'Prod')
  assert.equal(byName('prod(1)', importedRoot1.id)?.name, 'prod(1)')
  assert.equal(byName('Prod', importedRoot2.id)?.name, 'Prod')

  const hosts = db.listHosts()
  const byAlias = alias => hosts.find(host => host.alias === alias)
  assert.ok(byAlias('Web'))
  assert.ok(byAlias('web(1)'))
  assert.ok(byAlias('Web(2)'))
  assert.ok(byAlias('Api'))
  assert.equal(byAlias('web(1)').folderId, byName('Prod', importedRoot1.id).id)
  assert.equal(byAlias('Web(2)').folderId, byName('prod(1)', importedRoot1.id).id)
  assert.equal(byAlias('Api').folderId, byName('Prod', importedRoot2.id).id)
})

test('rejects wrong password, tampered files and unsupported formats with clear errors', async t => {
  const { encryption, importer, GGTermDatabase } = await loadImporter(t)
  const dir = tempDir(t, 'ggterm-encrypted-errors-')
  const payload = fullPayload(encryption)
  const filePath = writeAssetFile(dir, encryption, payload, 'correct-password')
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())

  assert.throws(
    () => importer.readEncryptedHostAssetsFile(filePath, 'wrong-password'),
    /密码错误或加密文件已损坏/
  )
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(filePath, ''),
    /请输入文件密码/
  )

  const encrypted = JSON.parse(
    JSON.stringify(encryption.createEncryptedHostAssetsFile(payload, 'correct-password'))
  )
  const tampered = {
    ...encrypted,
    ciphertext: `${encrypted.ciphertext.slice(0, -4)}AAAA`
  }
  const tamperedPath = join(dir, 'tampered.ggterm')
  writeFileSync(tamperedPath, JSON.stringify(tampered), 'utf8')
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(tamperedPath, 'correct-password'),
    /密码错误或加密文件已损坏/
  )

  const wrongFormatPath = join(dir, 'format.ggterm')
  writeFileSync(wrongFormatPath, JSON.stringify({ ...encrypted, format: 'other' }), 'utf8')
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(wrongFormatPath, 'correct-password'),
    /不是 GGTerm2 导出的加密资产文件/
  )

  const wrongVersionPath = join(dir, 'version.ggterm')
  writeFileSync(wrongVersionPath, JSON.stringify({ ...encrypted, version: 99 }), 'utf8')
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(wrongVersionPath, 'correct-password'),
    /不支持的加密资产文件版本/
  )

  const wrongPayloadPath = writeAssetFile(
    dir,
    encryption,
    { ...payload, formatVersion: 99 },
    'correct-password',
    'payload-version.ggterm'
  )
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(wrongPayloadPath, 'correct-password'),
    /不支持的资产数据版本/
  )

  const wrongStructurePath = writeAssetFile(
    dir,
    encryption,
    { ...payload, hosts: 'not-array' },
    'correct-password',
    'structure.ggterm'
  )
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(wrongStructurePath, 'correct-password'),
    /加密资产数据结构无效/
  )

  const wrongExtensionPath = writeAssetFile(
    dir,
    encryption,
    payload,
    'correct-password',
    'assets.txt'
  )
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(wrongExtensionPath, 'correct-password'),
    /仅支持导入 \.ggterm/
  )

  const malformedPath = join(dir, 'malformed.ggterm')
  writeFileSync(malformedPath, '{not valid json', 'utf8')
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(malformedPath, 'correct-password'),
    /不是有效的 JSON/
  )

  assert.throws(
    () =>
      importer.readEncryptedHostAssetsFile(filePath, 'correct-password', { maxBytes: 10 }),
    /大小限制/
  )
  assert.throws(
    () => importer.readEncryptedHostAssetsFile(join(dir, 'missing.ggterm'), 'correct-password'),
    /无法读取加密资产文件/
  )
  assert.equal(db.listHosts().length, 0)
  assert.equal(db.listFolders().length, 0)
  assert.equal(db.listProjects().length, 0)
})

test('malformed payload entries are sanitized with warnings and without credential leaks', async t => {
  const { encryption, importer, GGTermDatabase } = await loadImporter(t)
  const db = new GGTermDatabase(':memory:')
  t.after(() => db.close())
  const passwordSecret = 'ENCRYPTED_PASSWORD_SENTINEL_9a71'
  const keySecret = 'ENCRYPTED_KEY_SENTINEL_8b52'
  const payload = {
    formatVersion: encryption.HOST_ASSETS_EXPORT_VERSION,
    exportedAt: '2026-12-22T10:00:00.000Z',
    appVersion: '2.0.0',
    folders: [
      { id: 'self', name: 'Self', parentId: 'self', createdAt: 1, updatedAt: 2 },
      { id: 'missing-parent', name: 'Orphan', parentId: 'nope', createdAt: 1, updatedAt: 2 },
      { id: 'cycle-a', name: 'Cycle A', parentId: 'cycle-b', createdAt: 1, updatedAt: 2 },
      { id: 'cycle-b', name: 'Cycle B', parentId: 'cycle-a', createdAt: 1, updatedAt: 2 },
      { id: 'self', name: 'Duplicate', parentId: null, createdAt: 1, updatedAt: 2 },
      { id: 'unnamed', name: '   ', parentId: null, createdAt: 'bad', updatedAt: 'bad' },
      { name: 'Missing id' }
    ],
    hosts: [
      {
        id: 'ok-host',
        alias: '   ',
        hostname: '10.1.1.1',
        port: 70000,
        username: '',
        folderId: 'missing-folder',
        authMethod: 'manual',
        notes: 'N'.repeat(1500),
        accounts: [
          { id: 'acc-1', username: 'root', authMethod: 'password', password: passwordSecret, isDefault: true },
          { id: 'acc-2', username: 'ops', authMethod: 'key', privateKey: keySecret, isDefault: false },
          'bad-account'
        ],
        addresses: [
          { id: 'addr-1', hostname: '10.1.1.1', port: 2222, isDefault: true },
          { id: 'addr-bad', hostname: '' },
          'bad-address'
        ],
        jumpChains: [
          { id: 'chain-ok', name: 'Self hop ignored', addressId: 'addr-1', hopHostIds: ['ok-host'] },
          { id: 'chain-bad-addr', addressId: 'nope', hopHostIds: ['ok-host'] },
          { id: 'chain-bad-hop', addressId: 'addr-1', hopHostIds: ['missing-host'] }
        ],
        createdAt: 'bad',
        updatedAt: 'bad'
      },
      {
        id: 'peer-host',
        alias: 'Peer',
        hostname: '10.1.1.2',
        port: 22,
        username: 'root',
        folderId: null,
        authMethod: 'password',
        accounts: [],
        addresses: [{ id: 'peer-addr', hostname: '10.1.1.2', port: 22, isDefault: true }],
        jumpChains: [
          {
            id: 'chain-peer',
            addressId: 'peer-addr',
            hopHostIds: ['ok-host', 'ok-host', 'peer-host', 'missing-host', 123]
          }
        ],
        createdAt: 1,
        updatedAt: 2
      },
      { id: 'no-hostname', alias: 'No host', hostname: '  ' },
      { id: 'ok-host', alias: 'Duplicate', hostname: '10.1.1.3' },
      { alias: 'No id', hostname: '10.1.1.4' }
    ],
    projects: [
      {
        id: 'proj-1',
        name: '  ',
        localDirs: ['D:/ok', 123, ''],
        localFiles: ['D:/file.txt', null],
        hostIds: ['ok-host', 'missing-host', 'ok-host'],
        hostAccountScope: {
          'ok-host': ['acc-1', 'missing-account', 'acc-1'],
          'missing-host': ['acc-1']
        },
        createdAt: 'bad',
        updatedAt: 'bad'
      },
      { id: 'proj-1', name: 'Duplicate' },
      { name: 'Missing id' }
    ]
  }

  const parsed = importer.parseHostAssetsExportPayload(payload)
  const warnings = parsed.warnings.join('\n')
  assert.match(warnings, /目录 id 重复/)
  assert.match(warnings, /父目录无效或不存在/)
  assert.match(warnings, /将自身设为父目录/)
  assert.match(warnings, /目录父级循环/)
  assert.match(warnings, /目录名称为空/)
  assert.match(warnings, /缺少有效地址/)
  assert.match(warnings, /主机名称为空，已使用主机地址作为名称/)
  assert.match(warnings, /端口无效/)
  assert.match(warnings, /用户名为空/)
  assert.match(warnings, /引用的目录不存在/)
  assert.match(warnings, /认证方式无效/)
  assert.match(warnings, /备注超过 1000 字/)
  assert.match(warnings, /账号条目格式无效/)
  assert.match(warnings, /地址条目格式无效/)
  assert.match(warnings, /跳板链无效/)
  assert.match(warnings, /跳板引用无效/)
  assert.match(warnings, /项目名称为空/)
  assert.match(warnings, /项目的关联主机不存在或重复/)
  for (const secret of [passwordSecret, keySecret]) {
    assert.equal(warnings.includes(secret), false)
  }

  const result = db.importEncryptedHostAssets(parsed.payload)
  assert.equal(result.ok, true)
  assert.equal(result.importedHosts, 2)
  assert.equal(result.importedFolders, 5)
  assert.equal(result.importedProjects, 1)
  assert.equal(result.importedCredentialHosts, 1)
  assert.equal(JSON.stringify(result).includes(passwordSecret), false)
  assert.equal(JSON.stringify(result).includes(keySecret), false)

  const hosts = new Map(db.listHosts().map(host => [host.alias, host]))
  const okHost = hosts.get('10.1.1.1')
  assert.ok(okHost)
  assert.equal(okHost.port, 22)
  assert.equal(okHost.username, 'root')
  assert.equal(okHost.notes.length, 1000)
  assert.equal(okHost.accounts.length, 2)
  assert.equal(okHost.accounts.find(account => account.password)?.password, passwordSecret)
  assert.equal(okHost.accounts.find(account => account.privateKey)?.privateKey, keySecret)
  assert.equal((okHost.jumpChains ?? []).length, 0)

  const peer = hosts.get('Peer')
  assert.ok(peer)
  assert.equal(peer.accounts.length, 1)
  assert.equal(peer.accounts[0].id.length > 0, true)
  assert.equal(peer.addresses.length, 1)
  assert.equal(peer.addresses[0].hostname, '10.1.1.2')
  assert.equal(peer.jumpChains.length, 1)
  assert.deepEqual(peer.jumpChains[0].hopHostIds, [okHost.id])
  assert.equal(peer.jumpChains[0].addressId, peer.addresses[0].id)

  const project = db.listProjects()[0]
  assert.equal(project.name, '未命名项目')
  assert.deepEqual(project.localDirs, ['D:/ok'])
  assert.deepEqual(project.localFiles, ['D:/file.txt'])
  assert.deepEqual(project.hostIds, [okHost.id])
  assert.deepEqual(project.hostAccountScope, {
    [okHost.id]: [okHost.accounts.find(account => account.password).id]
  })
})

test('encrypted import transaction rolls back completely on database failure', async t => {
  const { encryption, importer, GGTermDatabase } = await loadImporter(t)
  const dir = mkdtempSync(join(tmpdir(), 'ggterm-encrypted-rollback-'))
  const dbPath = join(dir, 'ggterm.db')
  const db = new GGTermDatabase(dbPath)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const admin = new DatabaseSync(dbPath)
  admin.exec(`
    CREATE TRIGGER fail_encrypted_import
    BEFORE INSERT ON projects
    BEGIN
      SELECT RAISE(ABORT, 'forced encrypted import failure');
    END;
  `)
  admin.close()

  const payload = {
    formatVersion: encryption.HOST_ASSETS_EXPORT_VERSION,
    exportedAt: '2026-12-22T10:00:00.000Z',
    appVersion: '2.0.0',
    folders: [{ id: 'f1', name: 'Folder', parentId: null, createdAt: 1, updatedAt: 2 }],
    hosts: [
      {
        id: 'h1',
        alias: 'Host',
        hostname: '10.0.0.1',
        port: 22,
        username: 'root',
        folderId: 'f1',
        authMethod: 'password',
        isPinned: false,
        activeSubAgentCount: 0,
        lastUsedAt: 1,
        createdAt: 1,
        updatedAt: 2
      }
    ],
    projects: [
      {
        id: 'p1',
        name: 'boom-project',
        localDirs: [],
        localFiles: [],
        hostIds: ['h1'],
        isPinned: false,
        activeSubAgentCount: 0,
        createdAt: 1,
        updatedAt: 2
      }
    ]
  }
  const parsed = importer.parseHostAssetsExportPayload(payload)
  assert.throws(
    () => db.importEncryptedHostAssets(parsed.payload),
    /forced encrypted import failure/
  )
  assert.equal(db.listFolders().length, 0)
  assert.equal(db.listHosts().length, 0)
  assert.equal(db.listProjects().length, 0)
})

test('web fallback reports unsupported encrypted import without throwing', async t => {
  const { getBridge } = await loadImporter(t)
  const bridge = getBridge()
  const picked = await bridge.pickEncryptedHostAssetsFile()
  assert.equal(picked.ok, false)
  assert.match(picked.error, /浏览器|桌面端/)
  const dropped = await bridge.acceptDroppedEncryptedHostAssetsFile({
    name: 'assets.ggterm'
  })
  assert.equal(dropped.ok, false)
  assert.match(dropped.error, /拖放|桌面端/)
  const imported = await bridge.importEncryptedHostAssets({
    filePath: 'C:/tmp/assets.ggterm',
    password: 'secret'
  })
  assert.equal(imported.ok, false)
  assert.match(imported.error, /浏览器|桌面端/)
})
