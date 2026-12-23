<template>
  <div class="h5-app">
    <!-- 水印层 -->
    <div
      v-if="watermarkStyle.backgroundImage"
      class="watermark-layer"
      :style="watermarkStyle"
    ></div>

    <!-- ========== 加载状态 ========== -->
    <div v-if="pageState === 'loading'" class="state-page">
      <div class="spinner"></div>
      <p class="state-text">加载中...</p>
    </div>

    <!-- ========== 错误状态 ========== -->
    <div v-else-if="pageState === 'error'" class="state-page">
      <div class="error-icon">
        <svg viewBox="0 0 64 64" width="64" height="64">
          <circle cx="32" cy="32" r="30" fill="#F54A45" />
          <path d="M32 18V38" stroke="#fff" stroke-width="3.5" stroke-linecap="round" />
          <circle cx="32" cy="46" r="2.5" fill="#fff" />
        </svg>
      </div>
      <p class="state-text">{{ errorMsg }}</p>
      <button class="retry-btn" @click="handleRetry">重新加载</button>
    </div>

    <!-- ========== 身份验证页面 ========== -->
    <div v-else-if="pageState === 'verify'" class="verify-page">
      <header class="nav-bar">
        <span class="nav-title">本人信息核对</span>
      </header>
      <main class="content">
        <p v-if="sessionInfo?.formName" class="verify-form-name">
          确认单：{{ sessionInfo.formName }}
        </p>

        <div v-if="sessionInfo?.identityMode === 'hybrid'" class="card verify-card">
          <h2 class="verify-title">查看本人的签字记录</h2>
          <p v-if="loginHint" class="verify-desc" role="status">{{ loginHint }}</p>
          <template v-if="sessionInfo.feishuLoginEnabled">
            <button class="verify-btn" style="width:100%" :disabled="verifying || sendingSms" @click="startFeishuLogin">使用飞书账号识别本人</button>
            <p class="verify-desc">企业内部人员可使用飞书账号匹配预留手机号。</p>
          </template>
          <label class="verify-desc" for="identity-phone">完整手机号</label>
          <input id="identity-phone" v-model="phoneInput" class="text-input" type="tel" maxlength="24" aria-label="完整手机号" placeholder="请输入表格预留的完整11位手机号" autocomplete="tel" :disabled="verifying || sendingSms" @keyup.enter="handleIdentityVerify" />
          <div v-if="sessionInfo.smsRequired" class="sms-controls">
            <label class="verify-desc" for="identity-code">短信验证码</label>
            <div class="sms-row">
              <input id="identity-code" v-model="smsCode" class="text-input" inputmode="numeric" maxlength="6" autocomplete="one-time-code" aria-label="短信验证码" placeholder="请输入6位验证码" :disabled="verifying || sendingSms" @keyup.enter="handleIdentityVerify" />
              <button class="retry-btn sms-send" :disabled="!canSendSms" @click="handleSendSms">{{ sendingSms ? '发送中…' : smsCountdown > 0 ? smsCountdown + '秒后重试' : '获取验证码' }}</button>
            </div>
            <p class="verify-desc">验证码5分钟内有效。验证后仅显示本人的签字记录。</p>
          </div>
          <p v-else class="verify-desc">填写预留手机号核对后查看匹配到的本人记录。</p>
          <p v-if="sessionInfo.signMode === 'sequential'" class="verify-desc">按表格从上到下依次签字。未轮到您时可查看本人内容，轮到后自动开放签名。</p>
          <button class="verify-btn" style="margin-top:16px;width:100%" :disabled="!isIdentityInputValid || !isSmsInputValid || verifying || sendingSms" @click="handleIdentityVerify">{{ verifying ? '核对中…' : '核对并查看本人记录' }}</button>
        </div>
        <div v-else class="card verify-card">
          <h2 class="verify-title">核对签字人手机号</h2>
          <p class="verify-desc">输入制表人预留的完整11位手机号，核对一致后继续签字。</p>
          <p v-if="sessionInfo?.signMode === 'sequential'" class="verify-desc">按本确认单的名单顺序依次签字，前一位签完才能继续。</p>
          <select v-model="selectedSignerId" class="text-input" aria-label="选择签字人" :disabled="verifying || sendingSms" @change="resetVerification">
            <option value="">请选择签字人</option>
            <option v-for="s in sessionInfo?.signers || []" :key="s.id" :value="s.id" :disabled="s.canSign === false && !s.isSigned">{{ s.name }} · {{ s.maskedPhone }}{{ s.isSigned ? ' · 已签' : s.waitingFor ? ` · 等待${s.waitingFor}` : '' }}</option>
          </select>
          <button class="retry-btn" @click="refreshProgress">刷新签字进度</button>
          <div class="input-group" style="margin-top:16px">
            <input v-model="phoneInput" class="text-input" type="tel" inputmode="numeric" maxlength="11" aria-label="完整手机号" placeholder="请输入完整的11位手机号" autocomplete="tel-national" :disabled="verifying || sendingSms" @keyup.enter="handleVerify" />
          </div>
          <div v-if="sessionInfo?.smsRequired" class="sms-controls">
            <label class="verify-desc" for="legacy-code">短信验证码</label>
            <div class="sms-row">
              <input id="legacy-code" v-model="smsCode" class="text-input" inputmode="numeric" maxlength="6" autocomplete="one-time-code" aria-label="短信验证码" placeholder="请输入6位验证码" :disabled="verifying || sendingSms" @keyup.enter="handleVerify" />
              <button class="retry-btn sms-send" :disabled="!canSendSms" @click="handleSendSms">{{ sendingSms ? '发送中…' : smsCountdown > 0 ? smsCountdown + '秒后重试' : '获取验证码' }}</button>
            </div>
          </div>
          <p v-else class="verify-desc">仅核对号码是否一致，不发送短信。</p>
          <button class="verify-btn" style="margin-top:16px;width:100%" :disabled="!isPhoneInputValid || !isSmsInputValid || verifying || sendingSms" @click="handleVerify">{{ verifying ? '核对中…' : '核对并继续' }}</button>
        </div>
      </main>
    </div>

    <!-- ========== 记录列表页面 ========== -->
    <div v-else-if="pageState === 'records' && verifiedSigner" class="records-page">
      <header class="nav-bar">
        <button v-if="sessionInfo?.verifyIdentity" class="nav-btn" @click="handleBackToVerify" aria-label="返回">
          <svg viewBox="0 0 24 24" width="22" height="22">
            <path d="M15 6L9 12L15 18" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" />
          </svg>
        </button>
        <div v-else style="width: 40px"></div>
        <span class="nav-title">签字列表</span>
        <div style="width: 40px"></div>
      </header>
      <main class="content">
        <!-- 签字人信息 -->
        <div class="card signer-info-card">
          <div class="signer-avatar">{{ verifiedSigner.name.charAt(0) }}</div>
          <div class="signer-info">
            <p class="signer-name">{{ verifiedSigner.name }}</p>
            <p class="signer-phone">{{ maskPhone(verifiedSigner.phone) }}</p>
          </div>
          <button v-if="sessionInfo?.verifyIdentity" class="identity-switch" @click="handleBackToVerify">切换签字人</button>
        </div>

        <!-- 记录列表 -->
        <div class="card records-list-card">
          <div class="card-title">需要签字的记录 ({{ verifiedSigner.records.length }})</div>
          <div
            v-for="(record, index) in verifiedSigner.records"
            :key="`${record.signerId || ''}:${record.recordId}`"
            class="record-item"
            :class="{ 'no-border': index === verifiedSigner.records.length - 1 }"
            @click="handleSelectRecord(record)"
          >
            <div class="record-info">
              <span class="record-name">记录 {{ index + 1 }}</span>
              <span class="record-id">{{ record.recordId.slice(-8) }}</span>
            </div>
            <div class="record-status">
              <span
                class="status-tag"
                :class="record.isSigned ? 'tag-signed' : 'tag-pending'"
              >
                {{ record.isSigned ? '已签' : record.canSign === false ? '等待前序完成' : '待签' }}
              </span>
              <svg viewBox="0 0 24 24" width="18" height="18" class="arrow-icon">
                <path d="M9 6L15 12L9 18" stroke="#c9cdd4" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" />
              </svg>
            </div>
          </div>
        </div>
      </main>
    </div>

    <!-- ========== 签字表单页面 ========== -->
    <div v-else-if="pageState === 'form' && sessionData" class="form-page">
      <header class="nav-bar">
        <button class="nav-btn" @click="handleBackToRecords" aria-label="返回">
          <svg viewBox="0 0 24 24" width="22" height="22">
            <path d="M15 6L9 12L15 18" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" />
          </svg>
        </button>
        <span class="nav-title">签字确认</span>
        <button v-if="sessionInfo?.verifyIdentity" class="nav-btn identity-switch" @click="handleBackToVerify">切换签字人</button>
        <div v-else style="width: 40px"></div>
      </header>

      <main class="content" :class="{ 'has-bottom-bar': !sessionData.isSigned }">
        <!-- 确认单标题 + 状态标签 -->
        <div class="form-header">
          <div class="title-wrapper">
            <span class="title-bar"></span>
            <h1 class="form-title">{{ sessionData.formName }}</h1>
          </div>
          <span
            class="status-tag"
            :class="sessionData.isSigned ? 'tag-signed' : 'tag-pending'"
          >
            {{ sessionData.isSigned ? '已确认' : '待确认' }}
          </span>
        </div>

        <!-- 数据列表 -->
        <template v-if="sessionData.batchRecords">
          <p class="verify-desc">请确认以下 {{ sessionData.batchRecords.length }} 条业务数据，确认后签字一次，结果保存至您所在的签字行。</p>
          <section class="card batch-data-card" aria-labelledby="batch-table-title">
            <div class="batch-table-heading">
              <h2 id="batch-table-title" class="card-title">业务数据明细</h2>
              <span class="batch-record-count">共 {{ sessionData.batchRecords.length }} 条</span>
            </div>
            <p id="batch-table-hint" class="batch-table-hint">左右滑动查看所有字段，上下滑动查看全部记录；表头和行号固定显示。</p>
            <div class="batch-table-scroll" role="region" aria-labelledby="batch-table-title" aria-describedby="batch-table-hint" tabindex="0">
              <table class="batch-table">
                <caption class="visually-hidden">待确认的业务数据，按表格行顺序排列</caption>
                <thead>
                  <tr>
                    <th scope="col" class="batch-row-number">行号</th>
                    <th v-for="field in selectedFields" :key="field.id" scope="col">{{ field.name }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(record, recordIndex) in sessionData.batchRecords" :key="record.recordId">
                    <th scope="row" class="batch-row-number">{{ recordIndex + 1 }}</th>
                    <td v-for="field in selectedFields" :key="field.id">
                      <FieldValue :field="field" :value="record.recordData[field.id]" :session-id="sessionId" :record-id="record.recordId" :signer-id="currentSignerId" />
                    </td>
                  </tr>
                </tbody>
              </table>
              <p v-if="!sessionData.batchRecords.length" class="batch-table-empty">暂无业务数据</p>
            </div>
          </section>
        </template>
        <div v-else class="card data-card">
          <div
            v-for="(field, index) in displayFields"
            :key="index"
            class="data-item"
            :class="{ 'no-border': index === displayFields.length - 1 }"
          >
            <span class="data-label">{{ field.label }}</span>
            <span class="data-value">{{ field.value }}</span>
          </div>
        </div>

        <!-- 会签状态展示 -->
        <template v-if="sessionData.allSigners && sessionData.allSigners.length > 1">
          <div class="card signers-status-card">
            <div class="card-title">{{ sessionData.signMode === 'sequential' ? '逐级签字进度' : '会签进度' }}</div>
            <p class="verify-desc">{{ sessionData.signMode === 'sequential' ? '前序已签人员的姓名和签名显示在下方，签字进度自动更新。' : '签字状态自动更新，已完成的签名显示在姓名下方。' }}</p>
            <div
              v-for="signer in sessionData.allSigners"
              :key="signer.signerId"
              class="signer-status-item"
            >
              <div class="signer-status-left">
                <div
                  class="signer-dot"
                  :class="signer.isSigned ? 'dot-signed' : 'dot-pending'"
                ></div>
                <span class="signer-status-name">{{ signer.name }}</span>
              </div>
              <span
                class="status-tag"
                :class="signer.isSigned ? 'tag-signed' : 'tag-pending'"
              >
                {{ signer.isSigned ? '已签' : '待签' }}
              </span>
              <div v-if="signer.isSigned && signer.signatureUrl" class="completed-signature">
                <img :src="signer.signatureUrl" :alt="`${signer.name}的签名`" />
                <small v-if="signer.signedAt">{{ formatTime(signer.signedAt) }}</small>
              </div>
            </div>
          </div>
        </template>

        <!-- 已签字：展示签名图片 -->
        <template v-if="sessionData.isSigned">
          <div class="card signature-preview-card">
            <div class="card-title">电子签名</div>
            <div class="signature-preview">
              <img
                v-if="signatureUrl"
                :src="signatureUrl"
                alt="签名图片"
                class="signature-img"
              />
              <div v-else class="no-signature">
                <span>签名图片暂不可用</span>
              </div>
            </div>
            <div v-if="sessionData.signedAt" class="signed-time">
              <span class="time-label">签字时间</span>
              <span class="time-value">{{ formatTime(sessionData.signedAt) }}</span>
            </div>
            <div v-if="sessionData.currentSigner" class="signed-time">
              <span class="time-label">签字人</span>
              <span class="time-value">{{ sessionData.currentSigner.name }}</span>
            </div>
          </div>
        </template>

        <!-- 未签字：签名区域 -->
        <template v-else-if="sessionData.canSign === false"><div class="card"><p>{{ sessionInfo?.identityMode === 'hybrid' ? '请等待前序签字完成，轮到您后将自动开放签名。' : `请等待 ${sessionData.waitingFor} 完成签字。` }}</p><button @click="loadRecordData">刷新进度</button></div></template>
        <template v-else>
          <div class="card signature-card">
            <div class="signature-header">
              <span class="card-title">签字确认</span>
              <span class="signature-hint">请在下方区域内签字</span>
            </div>
            <SignaturePad
              ref="padRef"
              pen-color="#1a1a1a"
              :pen-size="3"
              background-color="#f5f6f8"
              @change="onSignatureChange"
            />
          </div>
        </template>
      </main>

      <!-- 底部提交按钮 -->
      <footer v-if="!sessionData.isSigned" class="bottom-bar">
        <button
          class="submit-btn"
          :class="{ loading: submitting }"
          :disabled="!canSubmit || submitting"
          @click="handleSubmit"
        >
          <span v-if="submitting" class="btn-spinner"></span>
          {{ submitting ? '提交中...' : '提交签字' }}
        </button>
      </footer>
    </div>

    <!-- ========== 成功状态 ========== -->
    <div v-else-if="pageState === 'success' || pageState === 'complete'" class="state-page result-page" role="status" aria-live="polite">
      <div class="result-icon result-icon-success">
        <svg viewBox="0 0 64 64" width="60" height="60">
          <circle cx="32" cy="32" r="30" fill="url(#successGrad)" />
          <defs>
            <linearGradient id="successGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#34D99A" />
              <stop offset="100%" stop-color="#12B77A" />
            </linearGradient>
          </defs>
          <path d="M20 33L28 41L44 25" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" fill="none" />
        </svg>
      </div>
      <h2 class="result-title">{{ pageState === 'complete' ? (sessionInfo?.identityMode === 'hybrid' ? '本人签字已完成' : '全部签字完成') : '签字确认成功' }}</h2>
      <p class="result-desc">{{ pageState === 'complete' ? (sessionInfo?.identityMode === 'hybrid' ? '您在本确认单中需要签署的记录均已完成。' : '本确认单的所有签字人均已完成签字。') : submitMessage }}</p>
      <p v-if="pageState === 'complete' && writebackFailed" class="result-desc result-desc-error">{{ submitMessage }}</p>

      <div class="result-info">
        <div v-if="sessionInfo" class="result-info-row">
          <span class="result-info-label">确认单</span>
          <span class="result-info-value">{{ sessionInfo.formName }}</span>
        </div>
        <div v-if="pageState === 'complete'" class="result-info-row">
          <span class="result-info-label">完成进度</span>
          <span class="result-info-value">{{ sessionInfo?.identityMode === 'hybrid' ? '本人全部记录已完成' : `${sessionInfo?.signers.length} / ${sessionInfo?.signers.length} 人已完成` }}</span>
        </div>
        <div v-if="signerNameText" class="result-info-row">
          <span class="result-info-label">签字人</span>
          <span class="result-info-value">{{ signerNameText }}</span>
        </div>
        <div v-if="signedTimeText" class="result-info-row">
          <span class="result-info-label">签字时间</span>
          <span class="result-info-value">{{ signedTimeText }}</span>
        </div>
      </div>

      <div v-if="receiptUrl || hasMoreRecords || verifiedSigner?.records.length" class="result-actions">
        <button v-if="verifiedSigner?.records.length" class="action-btn action-ghost" @click="viewCompletedRecords">查看已签内容</button>
        <button v-if="sessionInfo?.verifyIdentity" class="action-btn action-ghost" @click="handleBackToVerify">切换签字人</button>
        <button v-if="receiptUrl" class="action-btn action-ghost" @click="viewReceipt">
          查看回执
        </button>
        <button v-if="hasMoreRecords" class="action-btn action-primary" @click="handleBackToRecords">
          继续签下一条
        </button>
      </div>
    </div>

    <!-- ========== 失败状态 ========== -->
    <div v-else-if="pageState === 'failed'" class="state-page result-page">
      <div class="result-icon result-icon-fail">
        <svg viewBox="0 0 64 64" width="60" height="60">
          <circle cx="32" cy="32" r="30" fill="#F54A45" />
          <path d="M23 23L41 41M41 23L23 41" stroke="#fff" stroke-width="3.5" stroke-linecap="round" />
        </svg>
      </div>
      <h2 class="result-title">签字提交失败</h2>
      <p class="result-desc result-desc-error">{{ failedMsg || '网络异常，请稍后重试' }}</p>

      <div class="result-actions">
        <button class="action-btn action-primary" :disabled="submitting" @click="handleRetrySubmit">
          <span v-if="submitting" class="btn-spinner"></span>
          {{ submitting ? '重新提交中...' : '重新提交' }}
        </button>
        <button class="action-btn action-ghost" :disabled="submitting" @click="handleBackToForm">
          返回重新签名
        </button>
      </div>
    </div>

    <!-- Toast 提示 -->
    <Transition name="toast">
      <div v-if="toastVisible" class="toast">{{ toastMsg }}</div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import SignaturePad from './components/SignaturePad.vue'
import FieldValue from './components/FieldValue.vue'
import { sendSmsCode, verifyPhone, verifyIdentity, resumeIdentity, forgetIdentity, getMe, feishuLoginUrl, exchangeFeishuLogin, getSessionData, getSessionInfo, submitSignature, setAuthToken, getMyRecords } from './api'
import type { SessionDetail, SessionInfo, VerifiedSigner } from '@shared/types'

// ========== 类型定义 ==========
type PageState = 'loading' | 'error' | 'verify' | 'records' | 'form' | 'success' | 'complete' | 'failed'

// ========== 路由参数 ==========
const sessionId = ref('')
const currentRecordId = ref('')
const currentSignerId = ref('')

function parseRoute(): void {
  // 1. 尝试 hash 路由: #/v/:sessionId (验证页面) 或 #/s/:sessionId/:signerId/:recordId (直接签字)
  const hash = window.location.hash.slice(1).split('?')[0]
  if (hash.startsWith('/')) {
    const parts = hash.split('/').filter(Boolean)
    if (parts.length >= 2 && parts[0] === 'v') {
      sessionId.value = parts[1]
      return
    }
    if (parts.length >= 4 && parts[0] === 's') {
      sessionId.value = parts[1]
      currentSignerId.value = parts[2]
      currentRecordId.value = parts[3]
      return
    }
  }

  // 2. 尝试 query 参数
  const params = new URLSearchParams(window.location.search)
  const qSession = params.get('sessionId')
  if (qSession) {
    sessionId.value = qSession
    const qSigner = params.get('signerId')
    const qRecord = params.get('recordId')
    if (qSigner && qRecord) {
      currentSignerId.value = qSigner
      currentRecordId.value = qRecord
    }
    return
  }

  // 3. 尝试 path 路由: /h5/:sessionId/:recordId (兼容旧版)
  const pathname = window.location.pathname.replace(/\/+$/, '')
  const parts = pathname.split('/')
  const h5Index = parts.lastIndexOf('h5')
  if (h5Index !== -1 && parts[h5Index + 1]) {
    sessionId.value = parts[h5Index + 1]
    if (parts[h5Index + 2]) {
      currentRecordId.value = parts[h5Index + 2]
    }
    return
  }

  // 4. 回退：取路径最后一段
  if (parts.length >= 1) {
    sessionId.value = parts[parts.length - 1] || ''
  }
}

// ========== 页面状态 ==========
const pageState = ref<PageState>('loading')
const errorMsg = ref('加载失败')
const sessionData = ref<SessionDetail | null>(null)
const signatureUrl = ref('')
const receiptUrl = ref('')
const hasMoreRecords = ref(false)

// ========== Toast ==========
const toastVisible = ref(false)
const toastMsg = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

function showToast(msg: string): void {
  toastMsg.value = msg
  toastVisible.value = true
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastVisible.value = false
  }, 2500)
}

// ========== 身份验证 ==========
const phoneInput = ref('')
const loginHint = ref('')
const smsCode = ref('')
const sendingSms = ref(false)
const smsCountdown = ref(0)
let smsDeadline = 0
let smsTimer: ReturnType<typeof setInterval> | undefined
const isSmsInputValid = computed(() => !sessionInfo.value?.smsRequired || /^\d{6}$/.test(smsCode.value))
const canSendSms = computed(() => !sendingSms.value && !verifying.value && smsCountdown.value === 0 &&
  (sessionInfo.value?.identityMode === 'hybrid' ? isIdentityInputValid.value : isPhoneInputValid.value))
async function handleSendSms(): Promise<void> {
  if (!canSendSms.value) return
  sendingSms.value = true
  try {
    const result = await sendSmsCode(sessionId.value, { phone: normalizedPhone.value,
      ...(sessionInfo.value?.identityMode === 'hybrid' ? {} : {signerId:selectedSignerId.value}) })
    smsCode.value = ''
    smsDeadline = Date.now() + result.retryAfter * 1000
    smsCountdown.value = result.retryAfter
    if (smsTimer) clearInterval(smsTimer)
    smsTimer = setInterval(() => {
      smsCountdown.value = Math.max(0, Math.ceil((smsDeadline - Date.now()) / 1000))
      if (!smsCountdown.value && smsTimer) { clearInterval(smsTimer); smsTimer = undefined }
    }, 250)
    showToast('验证码已发送，请查看手机短信')
  } catch(e) { showToast(e instanceof Error ? e.message : '短信发送失败') }
  finally { sendingSms.value = false }
}
const selectedSignerId = ref('')
watch([phoneInput, selectedSignerId], () => { smsCode.value = '' })
const verifying = ref(false)
const verifiedSigner = ref<VerifiedSigner | null>(null)
const sessionInfo = ref<SessionInfo | null>(null)
const submitMessage = ref('')
const writebackFailed = ref(false)
const browsingCompleted = ref(false)
const isPhoneInputValid = computed(() => !!selectedSignerId.value && /^1\d{10}$/.test(phoneInput.value))
const normalizedPhone = computed(() => phoneInput.value.replace(/[\s()-]/g, '').replace(/^\+?86(?=1\d{10}$)/, ''))
const isIdentityInputValid = computed(() => /^1\d{10}$/.test(normalizedPhone.value))
function saveAuth(value: string): void {
  setAuthToken(value)
  try {
    const key = `esign-identity:${sessionId.value}`
    if (value) sessionStorage.setItem(key, JSON.stringify({token:value,expiresAt:Date.now()+25*60000}))
    else sessionStorage.removeItem(key)
  } catch { /* In-memory authorization still works when browser storage is disabled. */ }
}
function restoreAuth(): void {
  try {
    const cached = JSON.parse(sessionStorage.getItem(`esign-identity:${sessionId.value}`) || 'null')
    if (cached && cached.expiresAt > Date.now() && typeof cached.token === 'string') setAuthToken(cached.token)
  } catch { /* A fresh verification remains available. */ }
}
function startFeishuLogin(): void { window.location.assign(feishuLoginUrl(sessionId.value)) }
async function enterOwnRecords(signerId?: string): Promise<void> {
  const me = await getMe(sessionId.value, signerId)
  verifiedSigner.value = me
  currentSignerId.value = me.signerId
  sessionInfo.value = await getSessionInfo(sessionId.value)
  if (showCompletion(sessionInfo.value)) return
  const selected = me.records.find(r => r.recordId === currentRecordId.value && (!currentSignerId.value || r.signerId === currentSignerId.value))
  const target = selected || (me.records.length === 1 ? me.records[0] : undefined)
  if (target) { currentRecordId.value = target.recordId; currentSignerId.value = target.signerId || me.signerId; await loadRecordData() }
  else { currentRecordId.value = ''; pageState.value = 'records' }
}
async function handleIdentityVerify(): Promise<void> {
  if (!isIdentityInputValid.value || !isSmsInputValid.value || verifying.value || sendingSms.value) return
  verifying.value = true
  try {
    const result = await verifyIdentity(sessionId.value, normalizedPhone.value, smsCode.value)
    saveAuth(result.authToken)
    phoneInput.value = ''
    await enterOwnRecords()
  } catch(e) { showToast(e instanceof Error ? e.message : '核对失败') }
  finally { verifying.value = false }
}
function showCompletion(info: SessionInfo): boolean {
  if (browsingCompleted.value) return false
  if (info.identityMode === 'hybrid' && !info.identityVerified) return false
  if (info.identityMode === 'hybrid' && info.allSigned !== true) return false
  if (!info.signers.length || !info.signers.every(s => s.isSigned === true)) return false
  phoneInput.value = ''
  hasMoreRecords.value = false
  pageState.value = 'complete'
  return true
}
function resetVerification(): void {
  phoneInput.value = ''
  saveAuth('')
  verifiedSigner.value = null
  currentSignerId.value = ''
  sessionData.value = null
  lastPayload.value = null
}
async function refreshProgress(): Promise<void> {
  try {
    sessionInfo.value = await getSessionInfo(sessionId.value)
    if (showCompletion(sessionInfo.value)) return
    const selected = sessionInfo.value.signers.find(s => s.id === selectedSignerId.value)
    if (selected?.canSign === false && !selected.isSigned) {
      selectedSignerId.value = ''
      resetVerification()
    }
    showToast('签字进度已刷新')
  } catch (e) { showToast(e instanceof Error ? e.message : '获取签字进度失败') }
}
function maskPhone(phone: string): string { return phone.length >= 7 ? phone.slice(0,3)+'****'+phone.slice(-4) : phone }
async function handleVerify(): Promise<void> {
  if (!isPhoneInputValid.value || !isSmsInputValid.value || verifying.value || sendingSms.value) return
  verifying.value = true
  try {
    const signerId = selectedSignerId.value
    const result = await verifyPhone(sessionId.value, signerId, phoneInput.value, smsCode.value)
    if (pageState.value === 'complete') return
    if (selectedSignerId.value !== signerId) return
    if (result.verified && result.signer) {
      phoneInput.value = ''
      setAuthToken(result.authToken || '')
      verifiedSigner.value = result.signer
      currentSignerId.value = result.signer.signerId
      // 如果有指定的 recordId (直接链接), 直接跳转到签字表单
      if (currentRecordId.value) {
        currentSignerId.value = result.signer.signerId
        await loadRecordData()
      } else {
        pageState.value = 'records'
      }
    } else {
      showToast('手机号核对失败，请重试')
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : '验证失败，请重试')
  } finally {
    verifying.value = false
  }
}

async function handleBackToVerify(): Promise<void> {
  try { await forgetIdentity(sessionId.value) }
  catch(e) { showToast(e instanceof Error ? e.message : '切换失败，请重试'); return }
  verifiedSigner.value = null
  browsingCompleted.value = false
  resetVerification()
  selectedSignerId.value = ''
  sessionInfo.value = null
  pageState.value = 'verify'
  try { sessionInfo.value = await getSessionInfo(sessionId.value) } catch { /* Verification retry remains available. */ }
}

async function viewCompletedRecords(): Promise<void> {
  browsingCompleted.value = true
  await handleBackToRecords()
}

// ========== 记录选择 ==========
function handleSelectRecord(record: { recordId: string; isSigned: boolean; signerId?: string }): void {
  if (record.signerId) currentSignerId.value = record.signerId
  currentRecordId.value = record.recordId
  loadRecordData()
}

async function loadRecordData(): Promise<void> {
  pageState.value = 'loading'
  signatureEmpty.value = true
  try {
    const data = await getSessionData(
      sessionId.value,
      currentRecordId.value,
      currentSignerId.value || undefined
    )
    if (pageState.value !== 'loading') return
    sessionData.value = data
    const ext = data as SessionDetail & { signatureUrl?: string }
    signatureUrl.value = ext.signatureUrl || ''
    pageState.value = 'form'
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : '加载失败，请稍后重试'
    pageState.value = 'error'
  }
}

let refreshingProgress = false
async function updateLiveProgress(): Promise<void> {
  if (document.hidden || refreshingProgress || submitting.value || verifying.value) return
  if (!['form', 'verify', 'records', 'success'].includes(pageState.value)) return
  refreshingProgress = true
  try {
    let info = await getSessionInfo(sessionId.value)
    if (submitting.value || verifying.value || !['form', 'verify', 'records', 'success'].includes(pageState.value)) return
    sessionInfo.value = info
    if (info.identityMode === 'hybrid' && !info.identityVerified && verifiedSigner.value) {
      const remembered = await resumeIdentity(sessionId.value)
      if (remembered) {
        saveAuth(remembered.authToken)
        info = await getSessionInfo(sessionId.value)
        sessionInfo.value = info
      } else {
        resetVerification(); browsingCompleted.value = false; pageState.value = 'verify'
        showToast('核对已失效，请重新进入本人记录'); return
      }
    }
    if (info.identityMode === 'hybrid' && verifiedSigner.value) verifiedSigner.value.records = await getMyRecords(sessionId.value, verifiedSigner.value.signerId)
    if (showCompletion(info)) return
    if (pageState.value === 'form' && sessionData.value && currentSignerId.value && info.signMode !== 'single') {
      const recordId = currentRecordId.value
      const signerId = currentSignerId.value
      const latest = await getSessionData(sessionId.value, recordId, signerId, true)
      if (pageState.value === 'form' && currentRecordId.value === recordId && currentSignerId.value === signerId) {
        sessionData.value = { ...latest, batchRecords: sessionData.value?.batchRecords }
        signatureUrl.value = (latest as SessionDetail & { signatureUrl?: string }).signatureUrl || ''
      }
    }
  } catch { /* 自动刷新失败时保留当前签字内容，下次重试。 */ }
  finally { refreshingProgress = false }
}

async function handleBackToRecords(): Promise<void> {
  if (!verifiedSigner.value) { pageState.value = 'verify'; return }
  try {
    verifiedSigner.value.records = await getMyRecords(sessionId.value, verifiedSigner.value.signerId)
    currentRecordId.value = ''
    pageState.value = 'records'
  } catch(e) { showToast(e instanceof Error ? e.message : '获取签字进度失败'); handleBackToVerify() }
}

// ========== 签名 ==========
const padRef = ref<InstanceType<typeof SignaturePad>>()
const signatureEmpty = ref(true)
const submitting = ref(false)
const failedMsg = ref('')
const signedTimeText = ref('')
const signerNameText = ref('')

interface SubmitPayload {
  recordId: string
  signatureData: string
  signerPhone?: string
  signerId?: string
  signerName: string
}

/** 最近一次提交内容，失败后可直接重试，无需重新签名 */
const lastPayload = ref<SubmitPayload | null>(null)

function onSignatureChange(empty: boolean): void {
  signatureEmpty.value = empty
}

const canSubmit = computed(() => {
  if (!sessionData.value || sessionData.value.isSigned || sessionData.value.canSign === false) return false
  if (signatureEmpty.value) return false
  return true
})

async function submit(payload: SubmitPayload): Promise<void> {
  if (submitting.value) return
  submitting.value = true
  try {
    const result = await submitSignature(sessionId.value, payload)
    submitMessage.value = result.message
    writebackFailed.value = result.writebackSuccess === false
    receiptUrl.value = result.receiptUrl || ''
    hasMoreRecords.value = result.hasMoreRecords || false
    signerNameText.value = payload.signerName || ''
    signedTimeText.value = formatTime(new Date().toISOString())
    failedMsg.value = ''
    pageState.value = 'success'
    // 汇总读取失败不改变已提交成功的结果，后续自动刷新会继续确认。
    try {
      sessionInfo.value = await getSessionInfo(sessionId.value)
      showCompletion(sessionInfo.value)
    } catch { /* 保留本人的提交结果。 */ }
  } catch (e) {
    failedMsg.value = e instanceof Error ? e.message : '提交失败，请稍后重试'
    pageState.value = 'failed'
  } finally {
    submitting.value = false
  }
}

async function handleSubmit(): Promise<void> {
  if (!canSubmit.value || submitting.value) return

  const dataUrl = padRef.value?.save() || ''
  if (!dataUrl) {
    showToast('请先完成签名')
    return
  }

  lastPayload.value = {
    recordId: currentRecordId.value,
    signatureData: dataUrl,

    signerId: currentSignerId.value || verifiedSigner.value?.signerId || undefined,
    signerName: sessionData.value?.currentSigner?.name || verifiedSigner.value?.name || '签字人',
  }

  await submit(lastPayload.value)
}

/** 失败页：直接重试上一次提交 */
async function handleRetrySubmit(): Promise<void> {
  if (!lastPayload.value) {
    pageState.value = 'form'
    return
  }
  await submit(lastPayload.value)
}

/** 失败页：返回签字表单重新签名 */
function handleBackToForm(): void {
  signatureEmpty.value = true
  pageState.value = 'form'
}

// ========== 数据展示 ==========
const selectedFields = computed(() => (sessionData.value?.fields || [])
  .filter((f) => f.selected)
  .sort((a, b) => a.order - b.order))

const displayFields = computed(() => {
  if (!sessionData.value) return []
  const data = sessionData.value
  return selectedFields.value.map((f) => ({
      label: f.name,
      value: formatValue(data.recordData[f.id]),
    }))
})

function formatValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '-'
  if (typeof val === 'boolean') return val ? '是' : '否'
  if (typeof val === 'number') return String(val)
  if (typeof val === 'string') return val
  if (Array.isArray(val)) return val.map((v) => formatValue(v)).join(', ')
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.name === 'string') return obj.name
    return JSON.stringify(val)
  }
  return String(val)
}

// ========== 水印 ==========
const watermarkText = computed(() => {
  if (!sessionData.value) return ''
  const id = sessionData.value.sessionId.slice(-8).toUpperCase()
  return `电子签名 第${id}号`
})

const watermarkStyle = computed(() => {
  const text = watermarkText.value
  if (!text) return {} as Record<string, string>
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="200"><text x="30" y="110" fill="rgba(0,0,0,0.05)" font-size="15" font-family="PingFang SC, system-ui, sans-serif" transform="rotate(-25 140 100)">${text}</text></svg>`
  return {
    backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    backgroundRepeat: 'repeat',
  } as Record<string, string>
})

// ========== 操作 ==========
function viewReceipt(): void {
  if (receiptUrl.value) {
    window.open(receiptUrl.value, '_blank')
  }
}

function handleRetry(): void {
  if (!sessionInfo.value) { init(); return }
  if (verifiedSigner.value) {
    pageState.value = 'records'
  } else {
    pageState.value = 'verify'
  }
}

function formatTime(time: string): string {
  if (!time) return '-'
  const d = new Date(time)
  if (isNaN(d.getTime())) return time
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ========== 初始化 ==========
async function init(): Promise<void> {
  pageState.value = 'loading'
  browsingCompleted.value = false
  setAuthToken('')
  parseRoute()
  if (!sessionId.value) { errorMsg.value = '无效的链接'; pageState.value = 'error'; return }
  try {
    restoreAuth()
    sessionInfo.value = await getSessionInfo(sessionId.value)
    const loginParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
    if (sessionInfo.value.verifyIdentity && !sessionInfo.value.identityVerified && !loginParams.has('loginCode') && !loginParams.has('loginError')) {
      // A server-issued cookie remembers this table and browser. It contains no
      // phone number and is never copied into shared URLs or browser storage.
      try {
        const remembered = await resumeIdentity(sessionId.value)
        if (remembered) {
          saveAuth(remembered.authToken)
          await enterOwnRecords(sessionInfo.value.identityMode === 'hybrid' ? undefined : remembered.signerId)
          return
        }
      } catch { /* Expired/blocked cookies fall back to normal verification. */ }
    }
    if (sessionInfo.value.verifyIdentity && sessionInfo.value.identityMode === 'hybrid') {
      const params = new URLSearchParams(window.location.hash.split('?')[1] || '')
      const code = params.get('loginCode')
      const loginError = params.get('loginError')
      if (code || loginError) history.replaceState(null, '', `${location.pathname}${location.search}#/v/${sessionId.value}`)
      if (code) {
        try { saveAuth((await exchangeFeishuLogin(sessionId.value, code)).authToken); await enterOwnRecords(); return }
        catch(e) { saveAuth(''); loginHint.value = e instanceof Error ? e.message : '飞书登录失败，请填写本人信息' }
      }
      if (loginError) loginHint.value = loginError
      if (sessionInfo.value.identityVerified) {
        try { await enterOwnRecords(); return }
        catch { saveAuth(''); loginHint.value = '本人信息核对已失效，请重新核对' }
      }
      let attempted = false
      try { attempted = sessionStorage.getItem(`esign-feishu-attempt:${sessionId.value}`) === '1' } catch { attempted = true }
      if (/Feishu|Lark/i.test(navigator.userAgent) && sessionInfo.value.feishuLoginEnabled && !attempted && !loginError && !code) {
        try { sessionStorage.setItem(`esign-feishu-attempt:${sessionId.value}`, '1') } catch { /* Manual login remains available. */ }
        startFeishuLogin(); return
      }
      pageState.value = 'verify'; return
    }
    if (showCompletion(sessionInfo.value)) return
    if (sessionInfo.value.verifyIdentity) {
      selectedSignerId.value = sessionInfo.value.signers.length === 1 ? sessionInfo.value.signers[0].id : ''
      pageState.value = 'verify'
    } else {
      const result = await verifyPhone(sessionId.value, '', '')
      if (!result.signer) throw new Error('无法读取签字人')
      verifiedSigner.value = result.signer
      currentSignerId.value = result.signer.signerId
      currentRecordId.value = currentRecordId.value || result.signer.records[0]?.recordId || ''
      if (currentRecordId.value) await loadRecordData()
      else pageState.value = 'records'
    }
  } catch(e) { errorMsg.value = e instanceof Error ? e.message : '加载失败'; pageState.value = 'error' }
}

let progressTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  init()
  progressTimer = setInterval(updateLiveProgress, 8000)
  document.addEventListener('visibilitychange', updateLiveProgress)
})

onBeforeUnmount(() => {
  if (toastTimer) clearTimeout(toastTimer)
  if (progressTimer) clearInterval(progressTimer)
  if (smsTimer) clearInterval(smsTimer)
  document.removeEventListener('visibilitychange', updateLiveProgress)
})
</script>

<style scoped>
.sms-row { display:flex; align-items:center; gap:8px; }
.identity-switch { flex:none; width:auto; white-space:nowrap; border:0; background:transparent; color:#3370ff; font-size:12px; cursor:pointer; padding:8px; }
.nav-bar .identity-switch { color:#fff; width:auto; min-width:88px; }
.sms-row .text-input { flex:1; min-width:0; }
.sms-send { flex:none; white-space:nowrap; padding:12px; }
.sms-send:disabled { opacity:0.5; cursor:default; }

.signer-status-item{flex-wrap:wrap}
.completed-signature{flex-basis:100%;padding-top:10px}
.completed-signature img{display:block;width:100%;max-width:240px;height:90px;object-fit:contain;background:#f5f6f8;border-radius:6px}
.completed-signature small{display:block;margin-top:6px;color:#8f959e;font-size:12px}
/* ========== 根容器 ========== */
.h5-app {
  position: relative;
  min-height: 100vh;
  background: #f5f6f8;
}

/* ========== 水印层 ========== */
.watermark-layer {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 999;
}

@media (min-width: 481px) {
  .watermark-layer {
    max-width: 480px;
    left: 50%;
    transform: translateX(-50%);
  }
}

/* ========== 状态页面（加载/错误/成功） ========== */
.state-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 40px 24px;
  text-align: center;
}

.state-text {
  margin-top: 20px;
  font-size: 15px;
  color: #8f959e;
}

.spinner {
  width: 36px;
  height: 36px;
  border: 3px solid #e5e6eb;
  border-top-color: #3370ff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.retry-btn {
  margin-top: 24px;
  padding: 10px 32px;
  background: #3370ff;
  color: #fff;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 500;
  transition: background 0.2s;
}

.retry-btn:active { background: #245bdb; }

/* ========== 结果页面（成功/失败） ========== */
.result-page {
  justify-content: flex-start;
  padding-top: 96px;
  background: #fff;
  background-image: radial-gradient(
    420px 220px at 50% 0,
    rgba(51, 112, 255, 0.07),
    transparent 70%
  );
}

.result-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  animation: pop-in 0.4s ease;
}

.result-icon-success {
  width: 88px;
  height: 88px;
  border-radius: 50%;
  background: rgba(29, 201, 129, 0.1);
  box-shadow: 0 0 0 10px rgba(29, 201, 129, 0.05);
}

.result-icon-fail {
  width: 88px;
  height: 88px;
  border-radius: 50%;
  background: rgba(245, 74, 69, 0.09);
  box-shadow: 0 0 0 10px rgba(245, 74, 69, 0.04);
}

@keyframes pop-in {
  0% { transform: scale(0); opacity: 0; }
  60% { transform: scale(1.15); }
  100% { transform: scale(1); opacity: 1; }
}

.result-title {
  font-size: 21px;
  font-weight: 600;
  color: #1f2329;
  margin-top: 22px;
  letter-spacing: 0.3px;
}

.result-desc {
  font-size: 14px;
  color: #8f959e;
  line-height: 1.6;
  margin-top: 8px;
  max-width: 320px;
}

.result-desc-error {
  color: #d83931;
  background: #fff4f3;
  border: 1px solid #ffe2df;
  border-radius: 8px;
  padding: 10px 14px;
  margin-top: 14px;
  word-break: break-word;
}

.result-info {
  width: 100%;
  max-width: 360px;
  margin-top: 24px;
  padding: 4px 16px;
  background: #f8f9fb;
  border: 1px solid #eef0f3;
  border-radius: 12px;
  text-align: left;
}

.result-info-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 0;
  border-bottom: 1px solid #eef0f3;
}

.result-info-row:last-child {
  border-bottom: none;
}

.result-info-label {
  flex-shrink: 0;
  font-size: 13px;
  color: #8f959e;
}

.result-info-value {
  font-size: 13px;
  color: #1f2329;
  font-weight: 500;
  text-align: right;
  word-break: break-word;
}

.result-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  max-width: 360px;
  margin-top: 26px;
}

.action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 48px;
  border-radius: 12px;
  font-size: 16px;
  font-weight: 600;
  transition: all 0.2s;
}

.action-btn:active:not(:disabled) {
  transform: scale(0.985);
}

.action-primary {
  background: linear-gradient(135deg, #5590ff, #3370ff 55%, #2b62e8);
  color: #fff;
  box-shadow: 0 8px 18px -10px rgba(51, 112, 255, 0.95);
}

.action-primary:active:not(:disabled) {
  background: #245bdb;
}

.action-ghost {
  background: #f2f3f5;
  color: #4e5969;
}

.action-ghost:active:not(:disabled) {
  background: #e5e6eb;
}

.action-btn:disabled {
  opacity: 0.65;
}

/* 提交按钮 loading 小圆环 */
.btn-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid rgba(255, 255, 255, 0.45);
  border-top-color: #fff;
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
  flex-shrink: 0;
}

/* ========== 导航栏 ========== */
.nav-bar {
  position: sticky;
  top: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 8px;
  padding-top: env(safe-area-inset-top, 0px);
  background: #1f2329;
}

.nav-title {
  font-size: 17px;
  font-weight: 600;
  color: #fff;
}

.nav-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: 8px;
  transition: background 0.2s;
}

.nav-btn:active { background: rgba(255, 255, 255, 0.12); }

/* ========== 内容区域 ========== */
.content {
  padding: 16px;
  padding-bottom: 100px;
}

.content.has-bottom-bar { padding-bottom: 100px; }

/* ========== 身份验证页面 ========== */
.verify-form-name {
  margin: 0 4px 12px;
  font-size: 13px;
  color: #8f959e;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.verify-current {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
}

.verify-current-col {
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.verify-current-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.verify-current-label {
  font-size: 12px;
  color: #8f959e;
}

.verify-current-name {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.verify-current-badge {
  margin-left: auto;
  flex-shrink: 0;
  padding: 3px 10px;
  border-radius: 20px;
  background: #fff3e8;
  color: #d25f00;
  font-size: 12px;
  font-weight: 500;
}

.verify-current-names {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.verify-chip {
  padding: 5px 12px;
  border-radius: 20px;
  background: #f2f5ff;
  color: #3370ff;
  font-size: 13px;
  font-weight: 500;
}

.verify-card {
  text-align: center;
  padding: 32px 20px;
}

.verify-icon {
  display: flex;
  justify-content: center;
  margin-bottom: 20px;
}

.verify-title {
  font-size: 18px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 8px;
}

.verify-desc {
  font-size: 14px;
  color: #8f959e;
  margin-bottom: 24px;
}

.input-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.text-input {
  width: 100%;
  height: 48px;
  padding: 0 16px;
  background: #f7f8fa;
  border-radius: 10px;
  font-size: 16px;
  color: #1f2329;
  transition: background 0.2s;
  box-sizing: border-box;
}

.text-input::placeholder { color: #c9cdd4; }
.text-input:focus { background: #f0f1f5; }

.verify-btn {
  height: 48px;
  background: #3370ff;
  color: #fff;
  border-radius: 10px;
  font-size: 16px;
  font-weight: 600;
  transition: all 0.2s;
}

.verify-btn:active:not(:disabled) {
  background: #245bdb;
  transform: scale(0.98);
}

.verify-btn:disabled {
  background: #c9cdd4;
}

/* ========== 签字人信息卡片 ========== */
.signer-info-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px;
}

.signer-avatar {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: #3370ff;
  color: #fff;
  font-size: 20px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.signer-info {
  flex: 1;
  min-width: 0;
}

.signer-name {
  font-size: 16px;
  font-weight: 600;
  color: #1f2329;
}

.signer-phone {
  font-size: 13px;
  color: #8f959e;
  margin-top: 4px;
}

/* ========== 记录列表 ========== */
.records-list-card { padding: 16px; }

.record-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 0;
  border-bottom: 1px solid #f2f3f5;
  cursor: pointer;
  transition: background 0.2s;
}

.record-item:active { background: #f7f8fa; }

.record-item.no-border { border-bottom: none; padding-bottom: 4px; }
.record-item:first-child { padding-top: 4px; }

.record-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.record-name {
  font-size: 15px;
  font-weight: 500;
  color: #1f2329;
}

.record-id {
  font-size: 12px;
  color: #c9cdd4;
}

.record-status {
  display: flex;
  align-items: center;
  gap: 8px;
}

.arrow-icon { flex-shrink: 0; }

/* ========== 确认单标题 ========== */
.form-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.title-wrapper {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

.title-bar {
  flex-shrink: 0;
  width: 4px;
  height: 18px;
  border-radius: 2px;
  background: #3370ff;
}

.form-title {
  font-size: 18px;
  font-weight: 600;
  color: #1f2329;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ========== 状态标签 ========== */
.status-tag {
  flex-shrink: 0;
  padding: 3px 10px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
}

.tag-pending {
  background: #f2f3f5;
  color: #8f959e;
}

.tag-signed {
  background: rgba(29, 201, 129, 0.1);
  color: #1dc981;
}

/* ========== 卡片通用样式 ========== */
.card {
  background: #fff;
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 12px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
}

.card-title {
  font-size: 15px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 12px;
}

/* ========== 数据列表 ========== */
.batch-data-card { padding: 0; overflow: hidden; }
.batch-table-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 16px 6px; }
.batch-table-heading .card-title { margin-bottom: 0; }
.batch-record-count { flex-shrink: 0; color: #646a73; font-size: 12px; }
.batch-table-hint { padding: 0 16px 12px; color: #646a73; font-size: 12px; }
.batch-table-scroll { width: 100%; max-height: min(60vh, 520px); overflow: auto; -webkit-overflow-scrolling: touch; border-top: 1px solid #e5e6eb; }
.batch-table-scroll:focus-visible { outline: 2px solid #3370ff; outline-offset: -2px; }
.batch-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; line-height: 1.6; }
.batch-table th, .batch-table td { min-width: 136px; max-width: 240px; padding: 10px 12px; text-align: left; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; border-right: 1px solid #e5e6eb; border-bottom: 1px solid #e5e6eb; }
.batch-table thead th { position: sticky; top: 0; z-index: 2; background: #edf2ff; color: #394b75; font-weight: 600; }
.batch-table tbody td { background: #fff; }
.batch-table tbody tr:nth-child(even) td { background: #f7f9fc; }
.batch-table .batch-row-number { position: sticky; left: 0; z-index: 1; min-width: 48px; width: 48px; max-width: 48px; padding: 10px 8px; text-align: center; white-space: nowrap; background: #f2f4f8; color: #646a73; box-shadow: 2px 0 3px rgba(31, 35, 41, 0.05); }
.batch-table thead .batch-row-number { z-index: 3; background: #edf2ff; color: #394b75; }
.batch-table-empty { padding: 24px 16px; text-align: center; color: #646a73; }
.visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }

.data-item {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  padding: 13px 0;
  border-bottom: 1px solid #f2f3f5;
}

.data-item.no-border { border-bottom: none; padding-bottom: 4px; }
.data-item:first-child { padding-top: 4px; }

.data-label {
  flex-shrink: 0;
  font-size: 14px;
  color: #8f959e;
  max-width: 40%;
}

.data-value {
  font-size: 14px;
  color: #1f2329;
  text-align: right;
  word-break: break-word;
  flex: 1;
}

/* ========== 会签状态 ========== */
.signers-status-card { padding: 16px; }

.signer-status-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid #f2f3f5;
}

.signer-status-item:last-child { border-bottom: none; }

.signer-status-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.signer-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.dot-signed { background: #1dc981; }
.dot-pending { background: #c9cdd4; }

.signer-status-name {
  font-size: 14px;
  color: #1f2329;
}

/* ========== 签名区域 ========== */
.signature-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.signature-header .card-title { margin-bottom: 0; }

.signature-hint {
  font-size: 13px;
  color: #8f959e;
}

/* ========== 签名预览（已签字） ========== */
.signature-preview-card { padding: 16px; }

.signature-preview {
  width: 100%;
  min-height: 160px;
  border-radius: 8px;
  background: #f7f8fa;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid #f2f3f5;
}

.signature-img {
  max-width: 100%;
  max-height: 200px;
  object-fit: contain;
}

.no-signature {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: #c9cdd4;
  font-size: 13px;
}

.signed-time {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid #f2f3f5;
}

.time-label { font-size: 14px; color: #8f959e; }
.time-value { font-size: 14px; color: #1f2329; }

/* ========== 底部提交栏 ========== */
.bottom-bar {
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  z-index: 100;
  padding: 12px 16px;
  padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  background: #fff;
  border-top: 1px solid #f2f3f5;
}

@media (min-width: 481px) {
  .bottom-bar {
    max-width: 480px;
    left: 50%;
    transform: translateX(-50%);
  }
}

.submit-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 48px;
  background: #3370ff;
  color: #fff;
  border-radius: 10px;
  font-size: 16px;
  font-weight: 600;
  transition: all 0.2s;
}

.submit-btn:active:not(:disabled) {
  transform: scale(0.98);
  background: #245bdb;
}

.submit-btn:disabled { background: #c9cdd4; color: #fff; }

.submit-btn.loading {
  background: linear-gradient(135deg, #5590ff, #3370ff);
  opacity: 0.85;
}

/* ========== Toast ========== */
.toast {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  padding: 12px 24px;
  border-radius: 10px;
  font-size: 14px;
  z-index: 10000;
  max-width: 80%;
  text-align: center;
  line-height: 1.5;
}

.toast-enter-active,
.toast-leave-active { transition: opacity 0.3s ease; }

.toast-enter-from,
.toast-leave-to { opacity: 0; }
</style>
