import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTableForClipboard } from '../src/renderer/src/utils/markdown-table-copy.ts'

test('formats markdown tables as clean tab-separated clipboard text', () => {
  const text = formatTableForClipboard(
    ['主机', '角色', '状态'],
    [
      [
        '[PG数据库(SSD-主-204-PAF)](ggterm://host/host-1)',
        '**primary**',
        '读写，复制槽 active，`quorum` 同步，延迟 0 字节'
      ],
      [
        'PG数据库(SSD-备-205-PAF)',
        'secondary',
        '只读，`pg_is_in_recovery=t`，streaming，与主库 LSN 一致（BEEB/1E80FC58）'
      ]
    ]
  )

  assert.equal(
    text,
    [
      '主机\t角色\t状态',
      'PG数据库(SSD-主-204-PAF)\tprimary\t读写，复制槽 active，quorum 同步，延迟 0 字节',
      'PG数据库(SSD-备-205-PAF)\tsecondary\t只读，pg_is_in_recovery=t，streaming，与主库 LSN 一致（BEEB/1E80FC58）'
    ].join('\n')
  )
})

test('sanitizes cell control characters and fills missing cells', () => {
  const text = formatTableForClipboard(
    ['A', 'B'],
    [
      ['first\tcell\nnext line', '[docs](https://example.com/a)'],
      ['only one']
    ]
  )

  assert.equal(text, ['A\tB', 'first cell next line\tdocs', 'only one\t'].join('\n'))
})
