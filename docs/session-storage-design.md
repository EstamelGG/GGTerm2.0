# GGTerm 数据存储、压缩与归档设计

> 目标：在**完整保留历史会话**的前提下，控制 SQLite 与磁盘占用，并让删除会话、归档、异常退出后的资源清理都有明确、可预测的行为。

## 1. 总体决策

1. **单 SQLite 库**：所有会话共享 `ggterm2.db`，不按会话拆 DB。
2. **大文件与资源放文件系统**：截图、附件、大工具输出放 `resource-library/`，按 `threadId` 归属。
3. **归档与删除分离**：归档是状态变化 + 冷存储压缩，不删历史；删除才做物理清理。
4. **热、温、冷分层**：活跃会话明文；归档会话按条压缩；大文件外置并按需读取。
5. **后台维护**：压缩、SQLite vacuum、WAL checkpoint、孤立文件 GC 由启动/空闲任务执行，不阻塞交互。

### 为什么不按会话拆 SQLite

- 项目、主机、设置、计划任务、审计、侧边栏统计都需要跨会话查询。
- 每个 SQLite 文件都有独立 schema、WAL/SHM、页缓存、文件句柄；会话多后碎片和迁移成本高。
- 单库加 `thread_id` 索引足以支撑大量消息；单个会话删除在一个事务里完成。
- 仅当未来需要单会话独立加密或单文件导出/分享时，才考虑“中心目录库 + 会话分片库”的混合模式。

## 2. 目录结构

```text
~/Library/Application Support/GGTerm/
├── ggterm2.db                       # 中心库：会话/消息/项目/主机/设置/审计索引
├── ggterm2.db-wal
├── ggterm2.db-shm
└── resource-library/
    ├── sessions/
    │   └── <threadId>/
    │       ├── workspace/           # 会话临时工作目录
    │       ├── screenshots/         # 浏览器截图/视觉检查图片
    │       ├── artifacts/           # 大工具输出、归档附件、外置 BLOB
    │       └── tmp-<random>/        # 会话内随机临时目录
    ├── blobs/                       # 可选：内容寻址大文件库（去重）
    │   └── <sha256前两位>/<sha256>
    ├── tmp/                         # 应用级随机临时目录（TTL 清理）
    └── cache/                       # 可随时删除的派生缓存
```

路径规则：

1. 路径统一由 `src/main/local/resource-library.ts` 生成，业务代码不自行拼接。
2. 会话资源必须有 `threadId` 目录段，保证删除会话可一次性清理。
3. 会话目录存**相对路径**到 DB（如 `artifacts/audit/<id>.zst`），不要存绝对路径。
4. `workspace`、`screenshots`、`artifacts` 属于历史数据；`tmp`、`cache` 可自动回收。
5. 截图/大文件可选内容寻址去重：DB 存 `sha256` 和大小，删除时按引用计数或启动 mark-and-sweep 清理。

## 3. 数据分层

| 层级 | 内容 | 存储方式 | 生命周期 |
|---|---|---|---|
| **热 Hot** | 最近活跃会话、正在流式输出的消息、会话元数据、侧边栏索引 | `messages.parts_json` 明文；小索引明文 | 活跃期间不压缩 |
| **温 Warm** | 已归档/长期不活跃会话的消息正文 | `parts_zstd` 按条压缩；标题/摘要/时间保持明文 | 后台压缩，可恢复 |
| **冷 Cold** | 极旧会话、大工具输出、大附件、归档导出包 | 压缩文件 `artifacts/*.zst` 或归档块 | 按保留策略清理 |
| **缓存 Cache** | 缩略图、派生索引、临时下载 | `resource-library/cache`、`tmp` | TTL/启动清理，可随时删除 |
| **删除 Deleted** | 用户删除的会话 | 软删除宽限期 → DB 事务级联 + 资源目录物理删除 | 物理清理后不可恢复 |

## 4. SQLite 表与字段调整

### 4.1 核心表

保留现有表：

- `threads`：会话元数据、归档/置顶、资源作用域；
- `messages`：消息与 parts；
- `subagent_runs`：子代理运行记录；
- `context_summaries`：模型上下文压缩摘要；
- `exec_sessions`：交互式 Shell 快照/transcript；
- `audit_logs`：命令审计及输出；
- `hosts`、`projects`、`app_settings`：全局配置。

### 4.2 建议新增字段

`threads`：

```sql
ALTER TABLE threads ADD COLUMN archived_at INTEGER;
ALTER TABLE threads ADD COLUMN archive_reason TEXT;     -- manual / auto / project
ALTER TABLE threads ADD COLUMN deleted_at INTEGER;      -- 可选：软删除宽限期
ALTER TABLE threads ADD COLUMN storage_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE threads ADD COLUMN last_accessed_at INTEGER NOT NULL DEFAULT 0;
```

`messages`：

```sql
ALTER TABLE messages ADD COLUMN parts_codec TEXT;       -- 'json' | 'zstd'
ALTER TABLE messages ADD COLUMN parts_blob BLOB;        -- 压缩后的 parts
```

- 热数据：`parts_codec='json'`，`parts_json` 明文，`parts_blob=NULL`；
- 温数据：后台任务将 JSON 用 zstd 压缩写入 `parts_blob`，清空 `parts_json`，`parts_codec='zstd'`；
- 读取层统一透明解压，渲染层始终得到相同的 `ChatMessage[]`；
- 不压缩小消息（例如序列化后 < 4KB），避免压缩开销大于收益。

`audit_logs`：

```sql
ALTER TABLE audit_logs ADD COLUMN output_path TEXT;    -- 大输出外置时的相对路径
```

- 小输出（如 < 64KB）：继续 `output_gzip` 保存在 DB；
- 大输出：写到 `sessions/<threadId>/artifacts/audit/<auditId>.zst`，DB 保留 `output_preview`、`output_path`、`output_size`；
- 读取时优先读 `output_path`，不存在则回退 `output_gzip`/`output_preview`。

可选 `thread_artifacts` 表（用于配额、统计和清理）：

```sql
CREATE TABLE IF NOT EXISTS thread_artifacts (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,            -- workspace | screenshot | audit-output | attachment | export
  rel_path TEXT NOT NULL,
  sha256 TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER          -- 可选：TTL
);
CREATE INDEX idx_thread_artifacts_thread ON thread_artifacts(thread_id, kind);
```

## 5. 压缩策略

### 5.1 压缩算法

- **温数据消息 parts**：优先 **zstd**（Node 24 内置 `zstdCompressSync`），比 gzip 更快、压缩率通常更高；
- **冷归档/导出包**：zstd 或 brotli（只追求最大压缩率）；
- **审计输出**：已有 gzip 可保留兼容；新增大输出可改用 zstd 文件；
- 小于阈值的小对象不压缩；图片优先 WebP/优化 PNG，必要时按场景缩放。

### 5.2 触发条件

后台任务 `storageMaintenance()` 在启动后延迟执行，并在空闲/定时触发：

1. 会话已归档或超过 `compressAfterDays` 天未活跃；
2. `messages.parts_json` 长度超过阈值（默认 4KB）；
3. `subagent_runs.messages_json`、`exec_sessions.transcript` 过大时压缩或外置；
4. 不压缩 `is_streaming=1` 的消息，正在运行的 Agent 不触碰。

### 5.3 压缩粒度原则

- **按消息或固定块压缩**，不要整会话压成一个 blob；
- 按条压缩保证随机翻阅、分页、编辑、分支都能按需解压；
- 单条消息解压在毫秒级，虚拟列表滚动不受影响；
- 打开长会话应异步分批读取/解压，渲染层预取上一页，避免一次性解压整段历史造成打开卡顿；
- 状态为 `running` 的流式消息始终保持明文。

## 6. 归档设计

### 6.1 归档语义

归档 = 退出活跃列表 + 进入低频只读状态，**不是删除**：

- `threads.is_archived=1`，记录 `archived_at`、`archive_reason`；
- 会话从“最近/项目活跃列表”移入“已归档”区域；
- 仍可搜索、查看、恢复；恢复后清理归档字段。
- 归档时停止自动标题生成、上下文压缩等后台写操作；
- 若会话有运行中的 Agent/审批：先中止或要求等待结束，避免后台继续产生数据。

### 6.2 自动归档

- 按 `autoArchiveInactiveDays`（用户设置）扫描长期不活跃、非置顶会话；
- 自动归档只改状态，不删消息；
- 项目归档时级联归档其会话（现有逻辑已有，补归档时间/原因）。

### 6.3 归档后的存储动作

1. 立即：更新状态，取消未完成审批/后台任务；
2. 延迟（如 7 天后）：后台把消息 parts 转为 zstd；大输出外置；
3. 可选：把会话截图/附件打包为归档块或保留原目录；
4. 保留 DB 索引、标题、摘要、FTS 索引，保证搜索和恢复快速。

### 6.4 恢复归档

- `is_archived=0`，清空 `archived_at`；
- 消息仍可按消息粒度的 zstd 直接读取，无需全部解压；
- 若采用冷归档块，按需解压/挂载，不阻塞 UI；
- 恢复不需要新建 DB、不需要重写消息 ID。

### 6.5 归档保留策略

- 默认：归档不自动删除，永久保留；
- 可选设置 `keepArchivedDays`：归档满 N 天后标记待清理；再经过宽限期（如 30 天）物理删除；
- 用户显式删除时立即或经回收站宽限期删除；
- 提供单个归档会话导出为 `.tar.zst` 的能力，便于删除前留存。

## 7. 删除会话与 GC

### 7.1 删除流程

`deleteThreadData(threadId)` 统一处理：

1. 中止该会话的 Agent 流、关闭 SSH/本地 Shell，释放浏览器标签控制；
2. DB 事务内：
   - `DELETE FROM threads WHERE id = ?` → 级联删除 `messages`、`subagent_runs`、`context_summaries`；
   - 显式 `DELETE FROM exec_sessions WHERE thread_id = ?`；
   - 显式 `DELETE FROM audit_logs WHERE thread_id = ?`（当前无外键，必须显式删除）；
   - 如启用 `thread_artifacts`，随 `threads` 级联；
3. 事务提交后删除 `resource-library/sessions/<threadId>/`（幂等）；
4. 文件删除失败不阻断 DB 删除，记录孤立目录由启动 GC 兜底。

### 7.2 启动/定时 GC

启动后延迟运行 `storageMaintenance()`：

1. 读取 DB 中有效 `threadId` 集合；
2. 扫描 `resource-library/sessions/*`，清理 DB 不存在的孤立目录；
3. 清理 `resource-library/tmp/*` 中超过 TTL（默认 24h）的随机目录；
4. 清理 `resource-library/cache/*`；
5. 清理 `resource-library/blobs/*` 中无引用对象（mark-and-sweep 或引用计数）；
6. 统计会话资源占用，更新 `threads.storage_bytes`；
7. 执行消息压缩队列、数据库 vacuum/WAL checkpoint。

### 7.3 配额与清理优先级

可配置项：

- `storage.maxResourceLibraryMB`：资源库总上限；
- `storage.compressAfterDays`：默认 30 天；
- `storage.keepArchivedDays`：默认 0（永久保留）；
- `storage.tmpTTLHours`：默认 24 小时；
- `storage.screenshotRetentionDays`：默认 0（随会话保留）。

清理优先级：

`cache` → `tmp` → 过期截图/外置大输出 → 旧会话压缩 → 归档会话（仅在用户配置保留天数时）。

## 8. SQLite 空间回收

初始化新库：

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA auto_vacuum = INCREMENTAL;
PRAGMA journal_size_limit = 67108864; -- 64MB
```

维护任务：

- 现有库升级时执行一次 `VACUUM` 使 `auto_vacuum` 生效；
- 批量删除后执行 `PRAGMA incremental_vacuum`；
- 空闲/大删除后执行 `PRAGMA wal_checkpoint(TRUNCATE)`；
- 不在每次删除后 `VACUUM FULL`，只在 freelist 比例高且空闲时执行。

## 9. 搜索与翻阅体验

- 热消息明文，归档消息 zstd 透明解压，渲染层接口不变；
- 上下翻阅按消息随机读取，不整会话解压；
- 跨会话搜索：DB 维护 FTS5 索引（标题、摘要、消息文本片段），归档消息只索引必要片段，或搜索时按需解压候选；
- 编辑/重新发送/分支：读取时解压，写入时按当前层级策略重新压缩；
- 当前 `bootstrap` 一次返回所有会话消息的做法后续应改为按会话/分页懒加载，避免历史增长后启动慢。

## 10. 实施阶段

### 阶段 1：清理闭环（低风险）

- 资源目录统一按 `threadId` 组织，截图路径改为 `sessions/<threadId>/screenshots/`；
- `deleteThreadData` 事务删除 `threads` 级联数据 + `audit_logs` + `exec_sessions`；
- 删除后清理 `sessions/<threadId>/`；
- 启动 GC 清理孤立目录、过期 `tmp`、`cache`；
- SQLite WAL 限制与维护命令。

### 阶段 2：压缩与归档

- 增加 `archived_at/storage_bytes/last_accessed_at`；
- 归档任务、恢复流程和归档保留设置；
- 旧消息 `parts_zstd` 按条压缩 + 透明读取；
- 大审计输出/子代理记录外置到 `artifacts/`；
- 截图优化/去重。

### 阶段 3：配额与高级维护

- 内容寻址 `blobs` + 引用计数/GC；
- 资源占用 UI、清理临时文件入口、归档保留天数配置；
- 冷归档块/单会话导出 `.tar.zst`；
- bootstrap 消息按会话懒加载。

## 11. 当前实现与差距

已具备：

- 单库 WAL、`messages`/`subagent_runs`/`context_summaries` 级联删除；
- 会话资源库 `sessions/<threadId>/{workspace,screenshots,artifacts,tmp}`，截图按会话目录保存；
- `threads` 归档元数据（`archived_at/archive_reason`）、`storage_bytes/last_accessed_at`；
- `messages` 按条 zstd 压缩（归档会话后台压缩，读取透明解压）；
- 审计大输出外置到 `sessions/<threadId>/artifacts/audit/*.gz`，DB 保留 `output_path`；
- 删除会话事务删除 `threads` 级联数据、`exec_sessions`、`audit_logs`，并清理会话资源目录；
- 启动与定时 `storageMaintenance`：孤立目录 GC、`tmp` TTL、缓存清理、归档压缩、资源统计；
- SQLite `auto_vacuum=INCREMENTAL` 迁移、`incremental_vacuum`、WAL checkpoint。

后续可继续补齐：

1. `subagent_runs.messages_json`、`exec_sessions.transcript` 的压缩/外置；
2. 内容寻址 `blobs` 去重与引用计数；
3. 归档保留天数、回收站宽限期、配额设置 UI；
4. bootstrap 消息按会话/分页懒加载，避免历史很大时启动一次性加载过多消息。
