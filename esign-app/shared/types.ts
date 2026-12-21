/**
 * 共享类型定义 - 前后端通用
 */

/** 签字模式 */
export type SignMode = 'single' | 'multi' | 'sequential'

/** 签字人配置 */
export interface Signer {
  id: string
  name: string
  phone?: string
  userId?: string
  maskedPhone?: string
  /** 逐行签字中服务器核实的所属记录；不接受客户端指定归属 */
  recordId?: string
}

/** 同一条记录中一位签字人的姓名列和预留手机号列 */
export interface SignerFieldPair {
  nameField: string
  phoneField: string
}

/** 字段配置 */
export interface FieldConfig {
  id: string
  name: string
  type: number
  selected: boolean
  order: number
}

/** 回写配置 - 指定飞书表格中用于回写的字段 */
export interface WritebackConfig {
  /** 签字状态字段名 (写入 "已签"/"未签") */
  statusField: string
  /** 签名图片附件字段名 */
  signatureField: string
  /** 创建时自动补齐并复用「签字二维码」和「在线签字」列 */
  autoCreateEntryFields?: boolean
  /** 可选：创建时将签字二维码写入专用附件列 */
  qrCodeField?: string
  /** 可选：创建时将在线签字地址写入超链接或文本列 */
  signLinkField?: string
}

/** 创建签名会话请求 (Widget -> Server) */
export interface CreateSessionRequest {
  /** Bitable 应用 ID */
  appToken: string
  /** 数据表 ID */
  tableId: string
  /** 数据表名称 */
  tableName: string
  /** 选中的字段列表 */
  fields: FieldConfig[]
  /** 确认单名称 */
  formName: string
  /** 签字模式 */
  signMode: SignMode
  /** 是否验证身份 */
  verifyIdentity: boolean
  /** hybrid: 飞书登录或姓名与手机号核对；legacy 仅兼容旧集成 */
  identityMode?: 'hybrid' | 'legacy'
  /** 手动预留的签字人；逐行模式由后端从表格重新读取 */
  signers: Signer[]
  /** 记录 ID 列表 */
  recordIds: string[]
  /** manual 为手动名单；rows 为每行独立签字人 */
  participantMode?: 'manual' | 'rows'
  /** 逐级模式下确认整批内容，签名仅回写各签字人所在行 */
  batchConfirm?: boolean
  /** 逐行签字共用的姓名、手机号列 */
  rowSignerFields?: SignerFieldPair
  /** 逐行模式勾选的签字人 ID；省略时兼容旧版全选，空数组不允许创建 */
  rowSignerIds?: string[]
  /** 表格预留的签字人字段，每对字段对应一位签字人 */
  signerFields?: SignerFieldPair[]
  /** 兼容旧版通讯录签字人配置 */
  personField?: string
  /** 兼容旧版创建请求 */
  phoneField?: string
  /** 回写配置 */
  writebackConfig?: WritebackConfig
}

/** 会话基本信息 (Server -> H5 验证页) */
export interface SessionInfo {
  sessionId: string
  formName: string
  tableName: string
  signMode: SignMode
  verifyIdentity: boolean
  identityMode?: 'hybrid' | 'legacy'
  smsRequired?: boolean
  feishuLoginEnabled?: boolean
  identityVerified?: boolean
  allSigned?: boolean
  fields: FieldConfig[]
  recordIds: string[]
  signers: (Signer & { isSigned?: boolean; canSign?: boolean; waitingFor?: string })[]
  createdAt: string
  expiresAt: string
}

/** 创建签名会话响应 (Server -> Widget) */
export interface CreateSessionResponse {
  sessionId: string
  qrCodeUrl: string
  shareUrl: string
  /** 仅创建端保存，不能放进签字链接 */
  managementToken?: string
  entryWriteback?: EntryWritebackResult
}

/** 创建时签字入口写入结果；失败时可由创建端重试同一会话 */
export interface EntryWritebackResult {
  success: boolean
  totalRecords: number
  writtenRecords: number
  failedRecords: number
  message: string
}

/** 签字人验证结果 */
export interface VerifiedSigner {
  signerId: string
  name: string
  /** 仅返回脱敏手机号，免验证模式为空 */
  phone: string
  /** 该签字人需要签的记录列表 */
  records: SignerRecordItem[]
}

/** 签字人的记录项 */
export interface SignerRecordItem {
  signerId?: string
  recordId: string
  isSigned: boolean
  canSign?: boolean
  waitingFor?: string
  signedAt?: string
}

/** 手机号验证请求 (H5 -> Server) */
export interface VerifyPhoneRequest {
  signerId: string
  phone: string
  code?: string
}

/** 手机号验证响应 (Server -> H5) */
export interface VerifyPhoneResponse {
  authToken?: string
  verified: boolean
  signer?: VerifiedSigner
  /** 会话基本信息 */
  formName: string
  signMode: SignMode
}

/** 会话详情 (Server -> H5) */
export interface SessionDetail {
  sessionId: string
  formName: string
  signMode: SignMode
  verifyIdentity: boolean
  fields: FieldConfig[]
  /** 该记录的字段数据 */
  recordData: Record<string, unknown>
  batchRecords?: { recordId: string; recordData: Record<string, unknown> }[]
  /** 记录 ID */
  recordId: string
  /** 当前签字人信息 */
  currentSigner?: Signer
  canSign?: boolean
  waitingFor?: string
  /** 是否已签字 */
  isSigned: boolean
  /** 签字时间 */
  signedAt?: string
  /** 所有签字人状态 (会签模式) */
  allSigners?: SignerStatus[]
}

/** 签字人状态 (用于会签模式显示) */
export interface SignerStatus {
  signerId: string
  name: string
  isSigned: boolean
  canSign?: boolean
  waitingFor?: string
  signedAt?: string
  signatureUrl?: string
}

/** 提交签名请求 (H5 -> Server) */
export interface SubmitSignatureRequest {
  recordId: string
  /** 签名图片 base64 */
  signatureData: string
  /** 签字人 ID */
  signerId?: string
  /** 签字人姓名 */
  signerName: string
  authToken?: string
}

/** 提交签名响应 (Server -> H5) */
export interface SubmitSignatureResponse {
  success: boolean
  writebackSuccess?: boolean
  message: string
  /** 签名回执 URL */
  receiptUrl?: string
  /** 是否还有未签的记录 */
  hasMoreRecords?: boolean
}

/** 签字状态 */
export type SignatureStatus = 'pending' | 'viewed' | 'signed' | 'rejected'

/** 记录签字状态 (Server -> Widget) */
export interface RecordSignStatus {
  recordId: string
  status: SignatureStatus
  signedAt?: string
  signerName?: string
  signatureUrl?: string
  /** 各签字人状态 (会签模式) */
  signers?: SignerStatus[]
}

/** 会话状态概览 (Server -> Widget) */
export interface SessionStatus {
  sessionId: string
  totalRecords: number
  signedCount: number
  records: RecordSignStatus[]
}

/** 通用 API 响应包装 */
export interface ApiResponse<T = unknown> {
  code: number
  message: string
  data: T
}
