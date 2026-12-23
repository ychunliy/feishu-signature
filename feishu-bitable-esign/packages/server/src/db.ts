/**
 * SQLite 数据库初始化与操作
 * 使用 better-sqlite3 同步驱动
 */
import Database from 'better-sqlite3';
import path from 'path';

// 使用 process.cwd() 作为基础目录 (npm 脚本始终从 packages/server 运行)
const SERVER_ROOT = process.cwd();
const dbPath = process.env.DB_PATH || path.resolve(SERVER_ROOT, 'data.db');
const db = new Database(dbPath);

// 启用 WAL 模式提升并发读取性能
db.pragma('journal_mode = WAL');

// 创建数据表
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id              TEXT PRIMARY KEY,
    app_token       TEXT,
    table_id        TEXT,
    table_name      TEXT,
    form_name       TEXT,
    sign_mode       TEXT,
    verify_identity INTEGER DEFAULT 0,
    fields_config   TEXT,
    signers         TEXT,
    record_ids      TEXT,
    access_token    TEXT,
    phone_field     TEXT,
    status_field    TEXT,
    signature_field TEXT,
    created_at      TEXT,
    expires_at      TEXT
  );

  CREATE TABLE IF NOT EXISTS sign_records (
    id              TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL,
    record_id       TEXT NOT NULL,
    signer_id       TEXT,
    status          TEXT DEFAULT 'pending',
    signer_name     TEXT,
    signer_phone    TEXT,
    signature_path  TEXT,
    signed_at       TEXT,
    created_at      TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_sign_records_session
    ON sign_records(session_id);
  CREATE INDEX IF NOT EXISTS idx_sign_records_session_record
    ON sign_records(session_id, record_id);
  CREATE INDEX IF NOT EXISTS idx_sign_records_signer
    ON sign_records(session_id, signer_id);

  CREATE TABLE IF NOT EXISTS session_entry_writes (
    session_id      TEXT PRIMARY KEY,
    config          TEXT NOT NULL,
    qr_file_token   TEXT,
    pending_records TEXT NOT NULL
  );
`);

// ==================== 迁移: 为旧表添加新列 ====================

/**
 * 安全添加列 (如果列不存在)
 */
function addColumnIfNotExists(table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const exists = columns.some(c => c.name === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type};`);
    console.log(`[DB] 已添加列: ${table}.${column}`);
  }
}

// 迁移 sessions 表
addColumnIfNotExists('sessions', 'phone_field', 'TEXT');
addColumnIfNotExists('sessions', 'status_field', 'TEXT');
addColumnIfNotExists('sessions', 'signature_field', 'TEXT');
addColumnIfNotExists('sessions', 'identity_mode', "TEXT NOT NULL DEFAULT 'legacy'");
addColumnIfNotExists('sessions', 'content_record_ids', 'TEXT');

// 迁移 sign_records 表
addColumnIfNotExists('sign_records', 'signer_id', 'TEXT');

// ==================== 类型定义 ====================

/** sessions 表行类型 */
export interface SessionRow {
  content_record_ids: string | null;
  identity_mode: 'hybrid' | 'legacy';
  id: string;
  app_token: string;
  table_id: string;
  table_name: string;
  form_name: string;
  sign_mode: string;
  verify_identity: number;
  fields_config: string;
  signers: string;
  record_ids: string;
  access_token: string | null;
  phone_field: string | null;
  status_field: string | null;
  signature_field: string | null;
  created_at: string;
  expires_at: string;
}

/** sign_records 表行类型 */
export interface SignRecordRow {
  id: string;
  session_id: string;
  record_id: string;
  signer_id: string | null;
  status: string;
  signer_name: string | null;
  signer_phone: string | null;
  signature_path: string | null;
  signed_at: string | null;
  created_at: string;
}

/** 创建会话所需参数 */
export interface CreateSessionParams {
  id: string;
  app_token: string;
  table_id: string;
  table_name: string;
  form_name: string;
  sign_mode: string;
  verify_identity: number;
  fields_config: string;
  signers: string;
  record_ids: string;
  access_token: string | null;
  phone_field: string | null;
  status_field: string | null;
  signature_field: string | null;
  created_at: string;
  expires_at: string;
}

/** 创建签字记录所需参数 */
export interface CreateSignRecordParams {
  id: string;
  session_id: string;
  record_id: string;
  signer_id: string | null;
  status: string;
  signer_name: string | null;
  signer_phone: string | null;
  signature_path: string | null;
  signed_at: string | null;
  created_at: string;
}

// ==================== 数据库操作函数 ====================

/**
 * 根据 ID 获取会话
 */
export function getSession(sessionId: string): SessionRow | undefined {
  const stmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
  return stmt.get(sessionId) as SessionRow | undefined;
}

/**
 * 创建新会话
 */
export function createSession(params: CreateSessionParams): void {
  const stmt = db.prepare(`
    INSERT INTO sessions (
      id, app_token, table_id, table_name, form_name,
      sign_mode, verify_identity, fields_config, signers,
      record_ids, access_token, phone_field, status_field,
      signature_field, created_at, expires_at
    ) VALUES (
      @id, @app_token, @table_id, @table_name, @form_name,
      @sign_mode, @verify_identity, @fields_config, @signers,
      @record_ids, @access_token, @phone_field, @status_field,
      @signature_field, @created_at, @expires_at
    )
  `);
  stmt.run(params);
}

/**
 * 获取会话下的单条签字记录 (按 recordId, 兼容单签和会签)
 * 单签模式: signer_id 为 null 的记录
 * 会签模式: 按 signer_id 查找
 */
export function getSignRecord(
  sessionId: string,
  recordId: string,
  signerId?: string
): SignRecordRow | undefined {
  if (signerId) {
    const stmt = db.prepare(
      'SELECT * FROM sign_records WHERE session_id = ? AND record_id = ? AND signer_id = ?'
    );
    return stmt.get(sessionId, recordId, signerId) as SignRecordRow | undefined;
  }
  // 兼容: 取该 record 的第一条记录
  const stmt = db.prepare(
    'SELECT * FROM sign_records WHERE session_id = ? AND record_id = ? LIMIT 1'
  );
  return stmt.get(sessionId, recordId) as SignRecordRow | undefined;
}

/**
 * 获取某记录的所有签字记录 (会签模式)
 */
export function getSignRecordsByRecord(
  sessionId: string,
  recordId: string
): SignRecordRow[] {
  const stmt = db.prepare(
    'SELECT * FROM sign_records WHERE session_id = ? AND record_id = ? ORDER BY signed_at ASC'
  );
  return stmt.all(sessionId, recordId) as SignRecordRow[];
}

/**
 * 获取某签字人在会话下的所有签字记录
 */
export function getSignRecordsBySigner(
  sessionId: string,
  signerId: string
): SignRecordRow[] {
  const stmt = db.prepare(
    'SELECT * FROM sign_records WHERE session_id = ? AND signer_id = ? ORDER BY created_at ASC'
  );
  return stmt.all(sessionId, signerId) as SignRecordRow[];
}

/**
 * 获取会话下所有签字记录
 */
export function getSignRecordsBySession(sessionId: string): SignRecordRow[] {
  const stmt = db.prepare(
    'SELECT * FROM sign_records WHERE session_id = ? ORDER BY created_at ASC'
  );
  return stmt.all(sessionId) as SignRecordRow[];
}

/**
 * 创建签字记录
 */
export function createSignRecord(params: CreateSignRecordParams): void {
  const stmt = db.prepare(`
    INSERT INTO sign_records (
      id, session_id, record_id, signer_id, status,
      signer_name, signer_phone, signature_path,
      signed_at, created_at
    ) VALUES (
      @id, @session_id, @record_id, @signer_id, @status,
      @signer_name, @signer_phone, @signature_path,
      @signed_at, @created_at
    )
  `);
  stmt.run(params);
}

/**
 * 更新签字记录状态
 */
export function updateSignRecordStatus(
  id: string,
  status: string,
  signaturePath: string,
  signedAt: string
): void {
  const stmt = db.prepare(`
    UPDATE sign_records
    SET status = ?, signature_path = ?, signed_at = ?
    WHERE id = ?
  `);
  stmt.run(status, signaturePath, signedAt, id);
}

/**
 * 更新签字记录的查看状态
 */
export function markRecordViewed(
  sessionId: string,
  recordId: string,
  signerId?: string
): void {
  if (signerId) {
    const stmt = db.prepare(`
      UPDATE sign_records
      SET status = 'viewed'
      WHERE session_id = ? AND record_id = ? AND signer_id = ? AND status = 'pending'
    `);
    stmt.run(sessionId, recordId, signerId);
  } else {
    const stmt = db.prepare(`
      UPDATE sign_records
      SET status = 'viewed'
      WHERE session_id = ? AND record_id = ? AND status = 'pending'
    `);
    stmt.run(sessionId, recordId);
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS identity_auth (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, signer_ids TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_managers (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS feishu_login_states (
    state_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, browser_hash TEXT NOT NULL,
    redirect_uri TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS feishu_login_results (
    code_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, browser_hash TEXT NOT NULL,
    signer_ids TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS signer_auth (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, signer_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS auth_limits (
    scope TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS sms_challenges (
    challenge_key TEXT PRIMARY KEY, nonce TEXT NOT NULL, code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL
  );
`);
addColumnIfNotExists('identity_auth', 'auth_method', "TEXT NOT NULL DEFAULT 'match'");
addColumnIfNotExists('signer_auth', 'auth_method', "TEXT NOT NULL DEFAULT 'match'");
db.exec(`
  CREATE TABLE IF NOT EXISTS remembered_table_identities (
    token_hash TEXT PRIMARY KEY, app_token TEXT NOT NULL, table_id TEXT NOT NULL,
    phone TEXT NOT NULL, signer_name TEXT NOT NULL, auth_method TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);
export default db;
