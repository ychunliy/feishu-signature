<template>
  <div class="widget-app">
    <!-- ========== 顶部标题栏 ========== -->
    <header class="app-header">
      <div class="header-left">
        <div class="brand-mark">
          <svg viewBox="0 0 24 24" width="19" height="19">
            <path
              d="M4 16.8c2.6 0 4.1-1 5.3-2.7 1-1.4 1.6-3.2 2.6-4.4.9-1.1 1.9-1.6 2.7-1 1 .7.4 2.2-.7 3.3-1.6 1.6-3.6 2.6-5.3 4.2"
              fill="none"
              stroke="#fff"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <path d="M14.6 15.6h5.2" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" />
          </svg>
        </div>
        <div class="header-titles">
          <h1 class="app-title">签字确认</h1>
          <p class="app-subtitle">{{ isLocalDebug ? '本地调试 · 对多维表中数据进行签字确认' : '对多维表中数据进行签字确认' }}</p>
        </div>
      </div>
      <div class="header-right">
        <span
          class="status-badge"
          :class="`status-${connectionStatus}`"
        >
          <span class="status-dot"></span>
          {{ statusText }}
        </span>
        <button class="close-btn" @click="handleClose" aria-label="关闭">
          <svg viewBox="0 0 24 24" width="20" height="20">
            <path
              d="M6 6L18 18M18 6L6 18"
              stroke="#8f959e"
              stroke-width="1.8"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <!-- ========== 步骤指示器 ========== -->
    <StepIndicator :current-step="currentStep" />

    <!-- ========== 主内容区域 ========== -->
    <main class="app-content">
      <p v-if="!initializing && !isBitableAvailable()" class="preview-notice" role="status">界面预览：以下为示例数据，不能创建真实确认单。请从飞书表格打开本地调试插件。</p>
      <!-- 加载中 -->
      <div v-if="initializing" class="state-page">
        <div class="spinner"></div>
        <p class="state-text">正在连接多维表格...</p>
      </div>

      <div v-else-if="connectionError" class="state-page" role="alert">
        <p class="state-text">无法读取当前飞书表格</p>
        <p class="connection-error">{{ connectionError }}</p>
        <button class="btn btn-primary" @click="initBitable">重新连接</button>
      </div>

      <!-- Step 1: 字段选择 -->
      <FieldSelector
        v-else-if="currentStep === 1"
        v-model="selectedFieldIds"
        v-model:fields="fields"
        v-model:table-id="currentTableId"
        v-model:hide-empty="hideEmpty"
        v-model:hide-zero="hideZero"
        :tables="tables"
        @update:table-id="onTableChange"
      />

      <!-- Step 2: 确认单配置 -->
      <FormConfig
        v-else-if="currentStep === 2"
        v-model:form-name="formName"
        v-model:sign-mode="signMode"
        v-model:verify-identity="verifyIdentity"
        v-model:batch-confirm="batchConfirm"
        v-model:signers="signers"
        v-model:status-field="statusField"
        v-model:signature-field="signatureField"
        v-model:qr-code-field="qrCodeField"
        v-model:sign-link-field="signLinkField"
        v-model:auto-create-entry-fields="autoCreateEntryFields"
        v-model:selected-record-id="selectedRecordId"
        :available-fields="availableFieldsForConfig"
        :record-options="recordOptions"
        v-model:row-name-field="rowNameField"
        v-model:row-phone-field="rowPhoneField"
        :row-signers="rowSigners"
        v-model:row-signer-ids="selectedRowSignerIds"
        :row-loading="rowLoading"
        :row-error="rowError"
        :row-order-views="rowOrderViews"
        :row-order-view-id="rowOrderViewId"
        @update:row-order-view-id="onRowOrderViewChange"
        @reload-rows="loadRowSigners"
      />


      <!-- Step 3: 二维码结果 -->
      <QrResult
        v-else-if="currentStep === 3"
        :qr-code-url="qrCodeUrl"
        :share-url="shareUrl"
        :form-name="displayFormName"
        :verify-identity="verifyIdentity"
        :sign-mode="signMode"
        :entry-writeback="entryWriteback"
        :retrying-entries="retryingEntries"
        @retry-entries="handleRetryEntries"
        @copy-link="onCopyLink"
        @download-qr="onDownloadQr"
      />
      <p v-if="currentStep === 2 && createError" class="create-error" role="alert">{{ createError }}</p>
    </main>

    <!-- ========== 底部按钮栏 ========== -->
    <footer v-if="!initializing && !connectionError" class="app-footer">
      <!-- Step 1 -->
      <template v-if="currentStep === 1">
        <button class="btn btn-secondary" @click="handlePreview">
          在线预览
        </button>
        <button
          class="btn btn-primary"
          :disabled="selectedFieldIds.length === 0"
          @click="goNext"
        >
          下一步
        </button>
      </template>

      <!-- Step 2 -->
      <template v-else-if="currentStep === 2">
        <button class="btn btn-secondary" @click="goPrev">
          上一步
        </button>
        <button
          class="btn btn-primary"
          :disabled="creating"
          @click="handleCreate"
        >
          {{ creating ? '创建中...' : '创建' }}
        </button>
      </template>

      <!-- Step 3 -->
      <template v-else-if="currentStep === 3">
        <button class="btn btn-secondary" @click="handleRestart">
          重新创建
        </button>
        <button class="btn btn-primary" @click="handleClose">
          完成
        </button>
      </template>
    </footer>

    <!-- ========== Toast 提示 ========== -->
    <Transition name="toast">
      <div v-if="toastVisible" class="toast">{{ toastMsg }}</div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import StepIndicator from './components/StepIndicator.vue'
import FieldSelector from './components/FieldSelector.vue'
import FormConfig from './components/FormConfig.vue'
import QrResult from './components/QrResult.vue'
import type { IFieldMeta, ITable } from './types/bitable'
import {
  isBitableAvailable,
  getSelection,
  getTableList,
  getRecordIdsInViewOrder,
  getRowOrderViews,
  getTableMetaList,
  getFieldMetaList,
  checkEditable,
} from './api/bitable'
import { createSession, resolveSigners, retrySignEntries } from './api/server'
import type { EntryWritebackResult } from '@shared/types'
import type { Signer, SignMode, FieldConfig } from '@shared/types'

// ========== 步骤控制 ==========
const currentStep = ref(1)
const initializing = ref(true)
const creating = ref(false)
const createError = ref('')
const isLocalDebug = process.env.NODE_ENV === 'development'
const connectionError = ref('')

// ========== 连接状态 ==========
const connectionStatus = ref<'connected' | 'readonly' | 'disconnected'>(
  'disconnected'
)
const statusText = computed(() => {
  switch (connectionStatus.value) {
    case 'connected':
      return '已连接'
    case 'readonly':
      return '只读'
    default:
      return isBitableAvailable() ? '未连接' : '界面预览'
  }
})

// ========== Bitable 数据 ==========
const tables = ref<{ tableId: string; name: string }[]>([])
const currentTableId = ref('')
const appToken = ref('')  // Bitable 应用的 appToken (即 baseId)
const fields = ref<IFieldMeta[]>([])
/** 单人签字的目标记录 */
const recordOptions = ref<{ recordId: string; label: string; phone: string }[]>([])
/** 当前选中的共同签字记录 */
const selectedRecordId = ref('')
const recordIds = computed(() => selectedRecordId.value ? [selectedRecordId.value] : [])

// ========== Step 1 状态 ==========
const selectedFieldIds = ref<string[]>([])
const hideEmpty = ref(false)
const hideZero = ref(false)

// ========== Step 2 状态 ==========
const formName = ref('')
const signMode = ref<SignMode>('single')
const verifyIdentity = ref(false)
const batchConfirm = ref(true)
const signers = ref<Signer[]>([{ id: 'draft-1', name: '', phone: '' }])
const statusField = ref('签字状态')
const signatureField = ref('签名图片')
const qrCodeField = ref('')
const signLinkField = ref('')
const autoCreateEntryFields = ref(true)
const rowNameField = ref('')
const rowPhoneField = ref('')
const rowSigners = ref<Signer[]>([])
const selectedRowSignerIds = ref<string[]>([])
const rowRecordIds = ref<string[]>([])
const rowLoading = ref(false)
const rowError = ref('')
let rowReadVersion = 0
const rowOrderViews = ref<{ id: string; name: string }[]>([])
const rowOrderViewId = ref('')
function onRowOrderViewChange(viewId: string): void {
  rowOrderViewId.value = viewId
  void loadRowSigners()
}

watch(fields, list => {
  qrCodeField.value = ''
  signLinkField.value = ''
  rowNameField.value = (
    list.find(f => /^(姓名|签字人员|签字人|客户名称|名称)$/.test(f.name) && [1,3,11].includes(f.type))
    || list.find(f => /^姓名[（(]/.test(f.name) && f.type === 11)
  )?.name || ''
  rowPhoneField.value = list.find(f => /^(手机号码|手机号|电话号码|联系电话|电话)$/.test(f.name) && [1,13].includes(f.type))?.name || ''
})
watch([signMode, rowNameField, rowPhoneField, currentTableId, batchConfirm], () => { void loadRowSigners() })

async function loadRowSigners(): Promise<void> {
  const version = ++rowReadVersion
  rowSigners.value = []
  selectedRowSignerIds.value = []
  rowRecordIds.value = []
  rowError.value = ''
  rowLoading.value = false
  if (signMode.value === 'single') return
  if (!rowNameField.value || !rowPhoneField.value) { rowError.value = '请选择姓名列和手机号列'; return }
  if (!isBitableAvailable()) {
    rowSigners.value = recordOptions.value.map(r => ({ id: r.recordId, name: r.label, maskedPhone: r.phone.slice(0,3) + '****' + r.phone.slice(-4) }))
    selectedRowSignerIds.value = rowSigners.value.map(s => s.id)
    return
  }
  rowLoading.value = true
  try {
    const table = (await getTableList()).find(t => t.tableId === currentTableId.value)
    if (!table) throw new Error('找不到当前数据表')
    if (signMode.value === 'sequential') {
      const views = await getRowOrderViews(currentTableId.value)
      if (version !== rowReadVersion) return
      rowOrderViews.value = views
      if (!views.length) {
        rowOrderViewId.value = ''
        throw new Error('当前数据表没有表格视图，请先添加表格视图，再重新读取名单')
      }
      if (!views.some(v => v.id === rowOrderViewId.value)) {
        const selection = await getSelection()
        if (version !== rowReadVersion) return
        rowOrderViewId.value = views.find(v => selection.tableId === currentTableId.value && v.id === selection.viewId)?.id || views[0].id
      }
    }
    const ids = signMode.value === 'sequential'
      ? await getRecordIdsInViewOrder(currentTableId.value, rowOrderViewId.value)
      : [...new Set(await table.getRecordIdList())]
    if (!ids.length && signMode.value === 'sequential') throw new Error('所选表格视图没有可见记录，请检查筛选条件或切换顺序来源视图')
    if (!ids.length || ids.length > 1000) throw new Error('逐行签字支持1至1000条记录，请调整表格后重新读取')
    const signers = await resolveSigners({ appToken: appToken.value, tableId: currentTableId.value, recordIds: ids, signMode: signMode.value, batchConfirm: signMode.value === 'sequential' && batchConfirm.value, participantMode: 'rows', rowSignerFields: {nameField:rowNameField.value,phoneField:rowPhoneField.value} })
    if (version !== rowReadVersion) return
    rowSigners.value = signers
    selectedRowSignerIds.value = signers.map(s => s.id)
    rowRecordIds.value = ids
  } catch (e) {
    if (version === rowReadVersion) rowError.value = e instanceof Error ? e.message : '读取表格名单失败'
  } finally { if (version === rowReadVersion) rowLoading.value = false }
}

// ========== Step 3 状态 ==========
const qrCodeUrl = ref('')
const shareUrl = ref('')
const createdSessionId = ref('')
const managementToken = ref('')
const entryWriteback = ref<EntryWritebackResult>()
const retryingEntries = ref(false)

// ========== 显示用计算属性 ==========
const displayFormName = computed(
  () => formName.value || defaultFormName.value
)

/** 传递给 FormConfig 的可选字段列表 */
const availableFieldsForConfig = computed<FieldConfig[]>(() =>
  fields.value
    .map((f, index) => ({
      id: f.id,
      name: f.name,
      type: f.type,
      selected: true,
      order: index,
    }))
)

const defaultFormName = computed(() => {
  const tableName =
    tables.value.find((t) => t.tableId === currentTableId.value)?.name || ''
  return tableName || '签字确认单'
})

// 初次读取和切换数据表时用表名填充，保留在当前表内手动编辑的名称。
watch(defaultFormName, name => { formName.value = name }, { immediate: true })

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

// ========== 初始化 ==========
async function connectStep<T>(label: string, request: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('飞书未在 15 秒内响应，请刷新表格后重试')), 15000)
      }),
    ])
  } catch (e) {
    throw new Error(`${label}：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function initBitable(): Promise<void> {
  initializing.value = true
  connectionError.value = ''

  if (!isBitableAvailable()) {
    if (window.parent === window) {
      initMockData()
    } else {
      connectionError.value = '未收到飞书插件运行信息，请从带 debugPort=8080 的表格页面重新打开本地调试插件。'
    }
    connectionStatus.value = 'disconnected'
    initializing.value = false
    return
  }

  try {
    const editable = await connectStep('检查表格权限', checkEditable)

    const tableMetaList = await connectStep('读取数据表列表', getTableMetaList)
    tables.value = tableMetaList

    const selection = await connectStep('读取当前数据表', getSelection)
    currentTableId.value = selection.tableId
    appToken.value = selection.baseId  // baseId 即 appToken, 用于后端回写飞书表格

    const fieldMetaList = await connectStep('读取字段', getFieldMetaList)
    fields.value = fieldMetaList

    // 加载记录，供单人模式选择签字人；默认选中表格里当前选中的那一行
    await connectStep('读取表格记录', () => loadRecordOptions(selection.recordId))

    // 默认选中所有字段
    selectedFieldIds.value = fieldMetaList.map((f) => f.id)
    connectionStatus.value = editable ? 'connected' : 'readonly'
  } catch (e) {
    connectionError.value = e instanceof Error ? e.message : '连接飞书失败，请刷新表格后重试'
    tables.value = []
    fields.value = []
    selectedFieldIds.value = []
    recordOptions.value = []
    selectedRecordId.value = ''
    currentTableId.value = ''
    appToken.value = ''
    connectionStatus.value = 'disconnected'
  } finally {
    initializing.value = false
  }
}

/** 开发模式模拟数据 */
function initMockData(): void {
  tables.value = [
    { tableId: 'tbl_mock1', name: '签字测试表（示例）' },
    { tableId: 'tbl_mock2', name: '客户信息' },
    { tableId: 'tbl_mock3', name: '合同台账' },
  ]
  currentTableId.value = 'tbl_mock1'
  loadMockFields('tbl_mock1')
  recordOptions.value = [
    { recordId: 'rec_001', label: '张三', phone: '13222222222' },
    { recordId: 'rec_002', label: '李四', phone: '13233333333' },
    { recordId: 'rec_003', label: '王五', phone: '13244444444' },
  ]
  selectedRecordId.value = 'rec_001'
}

/** 根据数据表 ID 加载模拟字段 */
function loadMockFields(tableId: string): void {
  const mockFieldsMap: Record<string, IFieldMeta[]> = {
    tbl_mock1: [
      { id: 'fld1', name: '姓名', type: 3, property: {} },
      { id: 'fld2', name: '手机号码', type: 13, property: {} },
      { id: 'fld3', name: '订单金额', type: 2, property: {} },
      { id: 'fld4', name: '下单日期', type: 5, property: {} },
      { id: 'fld5', name: '是否付款', type: 7, property: {} },
      { id: 'fld6', name: '签字状态', type: 1, property: {} },
      { id: 'fld7', name: '签名图片', type: 17, property: {} },
    ],
    tbl_mock2: [
      { id: 'fld_a', name: '客户名称', type: 1, property: {} },
      { id: 'fld_b', name: '联系电话', type: 13, property: {} },
      { id: 'fld_c', name: '客户等级', type: 3, property: {} },
      { id: 'fld_d', name: '合同金额', type: 100002, property: {} },
    ],
    tbl_mock3: [
      { id: 'fld_x', name: '合同编号', type: 1, property: {} },
      { id: 'fld_y', name: '签约方', type: 1, property: {} },
      { id: 'fld_z', name: '合同状态', type: 3, property: {} },
      { id: 'fld_w', name: '附件', type: 17, property: {} },
    ],
  }
  fields.value = mockFieldsMap[tableId] || mockFieldsMap['tbl_mock1']
  selectedFieldIds.value = fields.value.map((f) => f.id)
}

// ========== 数据表切换 ==========
async function onTableChange(tableId: string): Promise<void> {
  currentTableId.value = tableId

  if (!isBitableAvailable()) {
    loadMockFields(tableId)
    return
  }

  try {
    const tableList = await getTableList()
    const table = tableList.find((t) => t.tableId === tableId)
    if (table) {
      await loadTableData(table)
    }
  } catch {
    showToast('切换数据表失败')
  }
}

/** 从 ITable 实例加载字段和记录 */
async function loadTableData(table: ITable): Promise<void> {
  const fieldMetaList = await table.getFieldMetaList()
  fields.value = fieldMetaList
  selectedFieldIds.value = fieldMetaList.map((f) => f.id)
  // 切换数据表后重新读取记录，默认仍选中表格中当前行
  const selection = await getSelection()
  await loadRecordOptions(selection.recordId)
}

/** 单元格值转纯文本 */
function cellToText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(cellToText).join('')
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.name === 'string') return obj.name
    if (typeof obj.link === 'string') return obj.link
  }
  return ''
}

/** 读取表格记录，生成「姓名 · 手机号」形式的可选项 */
async function loadRecordOptions(preselectId: string): Promise<void> {
  try {
    const tableList = await getTableList()
    const table = tableList.find((t) => t.tableId === currentTableId.value)
    if (!table) {
      recordOptions.value = []
      selectedRecordId.value = ''
      return
    }
    const ids = await table.getRecordIdList()
    const records = []
    const optionIds = [...new Set([...(preselectId && ids.includes(preselectId) ? [preselectId] : []), ...ids.slice(0, 100)])]
    for (let i = 0; i < optionIds.length; i += 10) records.push(...await Promise.all(optionIds.slice(i, i + 10).map(id => table.getRecord(id))))
    const nameMeta = fields.value.find(f => /^(姓名|客户名称|合同编号|订单编号|名称)$/.test(f.name)) || fields.value[0]
    const phoneMeta = fields.value.find(f => /^(手机号码|手机号|联系电话|电话)$/.test(f.name))

    recordOptions.value = records
      .map((r, index) => {
        const name = nameMeta ? cellToText(r.fields[nameMeta.id]) : ''
        const phone = phoneMeta ? cellToText(r.fields[phoneMeta.id]) : ''
        // 即使没有姓名和手机号，记录仍可用于无需验证的签字。
        return {
          recordId: r.recordId,
          label: name || phone || `记录 ${index + 1}`,
          phone,
        }
      })
      .filter(
        (item): item is { recordId: string; label: string; phone: string } =>
          item !== null
      )

    const exists = recordOptions.value.some((o) => o.recordId === preselectId)
    selectedRecordId.value = exists
      ? preselectId
      : recordOptions.value[0]?.recordId || ''
  } catch {
    recordOptions.value = []
    selectedRecordId.value = ''
  }
}

// ========== 步骤导航 ==========
function goNext(): void {
  if (currentStep.value === 1) {
    if (selectedFieldIds.value.length === 0) {
      showToast('请至少选择一个字段')
      return
    }
    currentStep.value = 2
  }
}

function goPrev(): void {
  if (currentStep.value > 1) {
    currentStep.value--
  }
}

// ========== 创建确认单 ==========
async function handleCreate(): Promise<void> {
  if (creating.value) return
  createError.value = ''

  // 确认单名称必填
  if (!formName.value.trim()) {
    showToast('请输入确认单名称')
    return
  }

  if (!isBitableAvailable()) { showToast('这是界面预览，请在飞书中创建真实确认单'); return }
  const rows = signMode.value !== 'single'
  if (rows && (rowLoading.value || rowError.value || !rowSigners.value.length)) { showToast(rowError.value || '请等待表格名单读取完成'); return }
  if (rows && !selectedRowSignerIds.value.length) { showToast('请至少勾选一位签字人'); return }
  if (!rows && !recordIds.value.length) { showToast('请选择签字记录'); return }
  if (!rows && !recordOptions.value.some(r => r.recordId === selectedRecordId.value)) { showToast('所选记录已失效，请重新选择签字记录'); return }
  if (!rows && (!signers.value.length || signers.value.length > 50)) { showToast('请配置1至50位签字人'); return }
  if (!rows && verifyIdentity.value && signers.value.some(s => !s.name.trim() || !/^1\d{10}$/.test((s.phone || '').replace(/[\s()-]/g, '').replace(/^\+?86(?=1\d{10}$)/, '')))) { showToast('请填写每位签字人的姓名和完整11位手机号'); return }
  if (!fields.value.some(f => f.name === statusField.value && [1,3,7].includes(f.type)) || !fields.value.some(f => f.name === signatureField.value && f.type === 17)) { showToast('请选择签字状态列和签名图片附件列'); return }
  const protectedColumns = [statusField.value, signatureField.value, ...(rows ? [rowNameField.value, rowPhoneField.value] : [])]
  if (!autoCreateEntryFields.value && ((qrCodeField.value && (protectedColumns.includes(qrCodeField.value) || !fields.value.some(f => f.name === qrCodeField.value && f.type === 17))) ||
      (signLinkField.value && (protectedColumns.includes(signLinkField.value) || !fields.value.some(f => f.name === signLinkField.value && [1,15].includes(f.type)))))) {
    showToast('请选择独立的二维码附件列和在线签字超链接或文本列'); return
  }
  creating.value = true

  try {
    const tableName =
      tables.value.find((t) => t.tableId === currentTableId.value)?.name || ''

    const selectedFields: FieldConfig[] = fields.value
      .filter((f) => selectedFieldIds.value.includes(f.id))
      .map((f, index) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        selected: true,
        order: index,
      }))

    const response = await createSession({
      appToken: appToken.value,
      tableId: currentTableId.value,
      tableName,
      fields: selectedFields,
      formName: formName.value.trim(),
      signMode: signMode.value,
      verifyIdentity: verifyIdentity.value,
      batchConfirm: rows && signMode.value === 'sequential' && batchConfirm.value,
      identityMode: 'hybrid',
      signers: rows ? [] : signers.value.map(s => ({ id: s.id, name: s.name.trim(), ...(verifyIdentity.value ? { phone: s.phone } : {}) })),
      participantMode: rows ? 'rows' : 'manual',
      ...(rows ? { rowSignerFields: { nameField: rowNameField.value, phoneField: rowPhoneField.value }, rowSignerIds: selectedRowSignerIds.value } : {}),
      recordIds: rows ? rowRecordIds.value : recordIds.value,
      writebackConfig: {
        statusField: statusField.value || '签字状态',
        signatureField: signatureField.value || '签名图片',
        autoCreateEntryFields: autoCreateEntryFields.value,
        ...(!autoCreateEntryFields.value && qrCodeField.value ? { qrCodeField: qrCodeField.value } : {}),
        ...(!autoCreateEntryFields.value && signLinkField.value ? { signLinkField: signLinkField.value } : {}),
      },
    })

    qrCodeUrl.value = response.qrCodeUrl
    shareUrl.value = response.shareUrl
    createdSessionId.value = response.sessionId
    managementToken.value = response.managementToken || ''
    entryWriteback.value = response.entryWriteback
    currentStep.value = 3
  } catch (e) {
    createError.value = e instanceof Error ? e.message : '创建失败，请重试'
    showToast(createError.value)
  } finally {
    creating.value = false
  }
}

// ========== 在线预览 ==========
async function handleRetryEntries(): Promise<void> {
  if (retryingEntries.value || !createdSessionId.value || !managementToken.value) return
  retryingEntries.value = true
  try {
    entryWriteback.value = await retrySignEntries(createdSessionId.value, managementToken.value)
  } catch (e) {
    showToast(e instanceof Error ? e.message : '签字入口写入失败，请重试')
  } finally { retryingEntries.value = false }
}

function handlePreview(): void {
  if (selectedFieldIds.value.length === 0) {
    showToast('请先选择至少一个字段')
    return
  }
  showToast('预览功能：将打开签字确认 H5 页面预览效果')
}

// ========== 重新创建 ==========
function handleRestart(): void {
  currentStep.value = 1
  qrCodeUrl.value = ''
  shareUrl.value = ''
  createdSessionId.value = ''
  managementToken.value = ''
  entryWriteback.value = undefined
}

// ========== QrResult 事件 ==========
function onCopyLink(url: string): void {
  if (url) {
    showToast('链接已复制到剪贴板')
  }
}

function onDownloadQr(_url: string): void {
  showToast('二维码已开始下载')
}

// ========== 关闭 ==========
function handleClose(): void {
  if (isBitableAvailable()) {
    // 在飞书环境中，尝试关闭 Widget
    // bitable SDK 可能提供关闭方法，此处降级处理
    showToast('请通过多维表格关闭此插件')
  } else {
    window.close()
  }
}

// ========== 生命周期 ==========
onMounted(() => {
  initBitable()
})
</script>

<style scoped>
.create-error{padding:12px;border:1px solid #f3b6b1;border-radius:8px;background:#fff1f0;color:#b42318;font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.preview-notice {padding:12px;background:#fff7e8;color:#8a5200;border:1px solid #f3d299;border-radius:8px;font-size:13px;line-height:1.6;margin-bottom:12px}
.widget-app {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  background: #f4f6fa;
  background-image: radial-gradient(
    560px 260px at 50% -120px,
    rgba(51, 112, 255, 0.12),
    transparent 70%
  );
}

/* ========== 顶部标题栏 ========== */
.app-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 18px;
  background: rgba(255, 255, 255, 0.9);
  border-bottom: 1px solid #eceef2;
  backdrop-filter: saturate(180%) blur(12px);
  -webkit-backdrop-filter: saturate(180%) blur(12px);
}

.header-left {
  display: flex;
  align-items: center;
  gap: 11px;
  flex: 1;
  min-width: 0;
}

.brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  flex-shrink: 0;
  background: linear-gradient(135deg, #6f9bff, #3370ff 55%, #2b62e8);
  box-shadow: 0 6px 14px -6px rgba(51, 112, 255, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.35);
}

.header-titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.app-title {
  font-size: 18px;
  font-weight: 700;
  color: #1f2329;
  line-height: 1.3;
  letter-spacing: 0.3px;
}

.app-subtitle {
  font-size: 12px;
  color: #8f959e;
  line-height: 1.4;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 连接状态徽标 */
.status-badge {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  border: 1px solid transparent;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.status-connected {
  background: rgba(29, 201, 129, 0.1);
  border-color: rgba(29, 201, 129, 0.22);
  color: #0fa968;
}

.status-connected .status-dot {
  background: #1dc981;
  box-shadow: 0 0 0 3px rgba(29, 201, 129, 0.16);
}

.status-readonly {
  background: rgba(255, 159, 22, 0.1);
  border-color: rgba(255, 159, 22, 0.24);
  color: #d97e00;
}

.status-readonly .status-dot {
  background: #ff9f16;
  box-shadow: 0 0 0 3px rgba(255, 159, 22, 0.16);
}

.status-disconnected {
  background: #f2f3f5;
  border-color: #e5e6eb;
  color: #8f959e;
}

.status-disconnected .status-dot {
  background: #c9cdd4;
}

/* 关闭按钮 */
.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  transition: background 0.2s, transform 0.15s;
}

.close-btn:hover {
  background: #f2f3f5;
}

.close-btn:active {
  transform: scale(0.92);
}

/* ========== 主内容区域 ========== */
.app-content {
  flex: 1;
  padding: 12px 16px 16px;
  overflow-y: auto;
}

/* 加载状态 */
.state-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80px 24px;
  text-align: center;
}

.spinner {
  width: 36px;
  height: 36px;
  border: 3px solid #e5e9f2;
  border-top-color: #3370ff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.connection-error {
  max-width: 100%;
  padding: 0 20px;
  color: #c23b3b;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.state-text {
  margin-top: 16px;
  font-size: 14px;
  color: #8f959e;
}

/* ========== 底部按钮栏 ========== */
.app-footer {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  padding-bottom: calc(12px + env(safe-area-inset-bottom, 0px));
  background: rgba(255, 255, 255, 0.94);
  border-top: 1px solid #eceef2;
  backdrop-filter: saturate(180%) blur(12px);
  -webkit-backdrop-filter: saturate(180%) blur(12px);
  box-shadow: 0 -8px 24px -18px rgba(31, 35, 41, 0.5);
}

.btn {
  flex: 1;
  height: 44px;
  border-radius: 10px;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.3px;
  transition: all 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.btn:active:not(:disabled) {
  transform: scale(0.985);
}

.btn-secondary {
  background: #f2f3f5;
  color: #4e5969;
}

.btn-secondary:hover:not(:disabled) {
  background: #e9ebf0;
}

.btn-secondary:active:not(:disabled) {
  background: #e3e4e8;
}

.btn-primary {
  background: linear-gradient(135deg, #5590ff, #3370ff 55%, #2b62e8);
  color: #fff;
  box-shadow: 0 8px 18px -10px rgba(51, 112, 255, 0.95);
}

.btn-primary:hover:not(:disabled) {
  box-shadow: 0 10px 22px -10px rgba(51, 112, 255, 0.9);
  filter: brightness(1.03);
}

.btn-primary:active:not(:disabled) {
  background: #245bdb;
}

.btn-primary:disabled {
  background: #e3e6eb;
  color: #b8bcc4;
  box-shadow: none;
  cursor: not-allowed;
}

/* ========== Toast ========== */
.toast {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: rgba(31, 35, 41, 0.92);
  color: #fff;
  padding: 12px 22px;
  border-radius: 12px;
  font-size: 14px;
  line-height: 1.5;
  z-index: 10000;
  max-width: 80%;
  text-align: center;
  box-shadow: 0 16px 36px -12px rgba(31, 35, 41, 0.6);
  backdrop-filter: blur(6px);
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.3s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}
</style>
