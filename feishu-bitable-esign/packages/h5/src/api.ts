import type {
  ApiResponse,
  SessionDetail,
  SessionInfo,
  SubmitSignatureRequest,
  SubmitSignatureResponse,
  VerifyPhoneResponse,
} from '@shared/types'

// When hosted at /esign/h5/, APIs belong to /esign/api/. This keeps the
// exported mobile page working with a deployment prefix and without localhost.
const configuredBase = import.meta.env.VITE_API_BASE_URL?.trim()
const BASE_URL = (configuredBase || new URL('../', window.location.href).href).replace(/\/+$/, '')

/**
 * 通用请求封装
 */
async function request<T>(url: string, options?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE_URL}${url}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...options?.headers,
      },
    })
  } catch {
    throw new Error('网络连接失败，请检查网络后重试')
  }

  if (!res.ok) {
    throw new Error(`请求失败 (${res.status})`)
  }

  const json: ApiResponse<T> = await res.json()

  if (json.code !== 0) {
    throw new Error(json.message || '请求失败')
  }

  return json.data
}

/**
 * 获取会话基本信息 (验证页展示签字人)
 * GET /api/sessions/:sessionId
 */
export function getSessionInfo(sessionId: string): Promise<SessionInfo> {
  return request<SessionInfo>(`/api/sessions/${sessionId}`)
}

let authToken = ''
export function setAuthToken(value: string): void { authToken = value }
export async function getAttachment(sessionId: string, recordId: string, fieldId: string, fileToken: string, signerId: string, signal?: AbortSignal): Promise<Blob> {
  const parts = [sessionId, 'attachments', recordId, fieldId, fileToken].map(encodeURIComponent)
  const res = await fetch(`${BASE_URL}/api/sessions/${parts.join('/')}?signerId=${encodeURIComponent(signerId)}`, {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {}, signal,
  })
  if (!res.ok) throw new Error('附件暂时无法加载')
  return res.blob()
}
export function verifyPhone(sessionId: string, signerId: string, phone: string, code?: string): Promise<VerifyPhoneResponse> {
  return request(`/api/sessions/${sessionId}/verify-phone`, {method:'POST',credentials:'include',body:JSON.stringify({signerId,phone,code})})
}
export function getMyRecords(sessionId: string, signerId: string): Promise<import('@shared/types').SignerRecordItem[]> {
  return request(`/api/sessions/${sessionId}/my-records?signerId=${encodeURIComponent(signerId)}`)
}

export function verifyIdentity(sessionId: string, phone: string, code?: string): Promise<{authToken:string}> {
  return request(`/api/sessions/${sessionId}/verify-identity`, {method:'POST',credentials:'include',body:JSON.stringify({phone,code})})
}
export function getMe(sessionId: string, signerId?: string): Promise<import('@shared/types').VerifiedSigner> {
  return request(`/api/sessions/${sessionId}/me${signerId ? '?signerId=' + encodeURIComponent(signerId) : ''}`)
}
export function resumeIdentity(sessionId: string): Promise<{authToken:string;signerId:string} | null> {
  return request(`/api/sessions/${sessionId}/resume-identity`, {method:'POST',credentials:'include',body:'{}'})
}
export function forgetIdentity(sessionId: string): Promise<{forgotten:boolean}> {
  return request(`/api/sessions/${sessionId}/forget-identity`, {method:'POST',credentials:'include',body:'{}'})
}
export function feishuLoginUrl(sessionId: string): string {
  return `${BASE_URL}/api/auth/feishu/start/${encodeURIComponent(sessionId)}`
}
export function exchangeFeishuLogin(sessionId: string, code: string): Promise<{authToken:string}> {
  return request('/api/auth/feishu/exchange', {method:'POST',credentials:'include',body:JSON.stringify({sessionId,code})})
}

/**
 * 获取会话记录数据
 * GET /api/sessions/:sessionId/records/:recordId?signerId=xxx
 */
export function getSessionData(
  sessionId: string,
  recordId: string,
  signerId?: string,
  progressOnly = false
): Promise<SessionDetail> {
  const params = new URLSearchParams()
  if (signerId) params.set('signerId', signerId)
  if (progressOnly) params.set('progressOnly', '1')
  const query = params.size ? '?' + params.toString() : ''
  return request<SessionDetail & { signatureUrl?: string }>(
    `/api/sessions/${sessionId}/records/${recordId}${query}`
  )
}

/**
 * 提交签名
 * POST /api/sign/:sessionId/sign
 */
export function submitSignature(
  sessionId: string,
  data: SubmitSignatureRequest
): Promise<SubmitSignatureResponse> {
  return request<SubmitSignatureResponse>(
    `/api/sign/${sessionId}/sign`,
    {
      method: 'POST',
      body: JSON.stringify(data),
    }
  )
}

export function sendSmsCode(sessionId: string, data: { name?: string; signerId?: string; phone: string }): Promise<{retryAfter:number;expiresIn:number}> {
  return request(`/api/sessions/${sessionId}/send-code`, {method:'POST',body:JSON.stringify(data)})
}
