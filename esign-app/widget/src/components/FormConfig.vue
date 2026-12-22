<template>
  <div class="     form-config">
    <section class="card">
      <h3>确认单名称</h3>
      <input :value="formName" aria-label="确认单名称" placeholder="请输入确认单名称" maxlength="100" @input="emit('update:formName', ($event.target as HTMLInputElement).value)" />
    </section>
    <section class="card">
      <h3>签字方式</h3>
      <div class="modes">
        <button v-for="mode in modes" :key="mode.key" type="button" :class="{ active: selectedMode === mode.key }" :aria-pressed="selectedMode === mode.key" @click="chooseMode(mode.key)">
          <strong>{{ mode.title }}</strong><small>{{ mode.desc }}</small>
        </button>
      </div>
    </section>
    <section v-if="signMode === 'single'" class="card">
      <h3>待签字记录</h3>
      <label>选择记录
        <select :value="selectedRecordId" aria-label="待签字记录" @change="emit('update:selectedRecordId', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择要签字确认的一条记录</option>
          <option v-for="r in recordOptions" :key="r.recordId" :value="r.recordId">{{ r.label }}</option>
        </select>
      </label>
      <p>签字人确认这条记录的内容，签名保存到这条记录。</p>
    </section>
    <section v-if="signMode !== 'single'" class="card">
      <h3>表格签字人（每行一人）</h3>
      <label v-if="signMode === 'sequential'" class="entry-auto">
        <input type="checkbox" aria-label="整批数据确认" :checked="batchConfirm" @change="emit('update:batchConfirm', ($event.target as HTMLInputElement).checked)" />
        <span>整批数据确认</span>
      </label>
      <p v-if="signMode === 'sequential' && batchConfirm">姓名、手机号不要求每行填写；两项都填写且手机号有效的行读入签字名单，缺少任一项的行保留为业务内容，不影响创建。签字人按行顺序确认同一批业务内容，各签一次，签名和状态回写到各自所在行。至少需要一位签字人；已填写的手机号需为完整11位。取消勾选可恢复每人只签自己一行。</p>
      <label v-if="signMode === 'sequential'">顺序来源视图
        <select :value="rowOrderViewId" aria-label="顺序来源视图" :disabled="rowLoading" @change="emit('update:rowOrderViewId', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择表格视图</option>
          <option v-for="view in rowOrderViews" :key="view.id" :value="view.id">{{ view.name }}</option>
        </select>
      </label>
      <label>姓名列
        <select :value="rowNameField" aria-label="表格姓名列" @change="emit('update:rowNameField', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择姓名列</option><option v-for="f in availableFields.filter(f => [1,3,11].includes(f.type))" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      <p>姓名支持文本、单选和人员字段。人员字段每格请选择一人，读取其显示姓名；手机号使用下方所选列。</p>
      <label>手机号列
        <select :value="rowPhoneField" aria-label="表格手机号列" @change="emit('update:rowPhoneField', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择手机号列</option><option v-for="f in availableFields.filter(f => [1,13].includes(f.type))" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      <p>{{ signMode === 'sequential' ? '按所选表格视图从上到下读取名单' : '自动读取当前数据表的所有行' }}，最多1000行，默认全选，可勾选本次参与的人。{{ signMode === 'sequential' ? '前一位签完后下一位才能签，调整表格顺序后请重新读取名单。' : '名单按姓名拼音排列，每人仅查看并独立签署自己的记录。' }}仅勾选的人参与签字。可用飞书账号识别，或输入预留手机号核对；启用短信时需验证码。重新读取名单后恢复全选。</p>
      <button type="button" :disabled="rowLoading" @click="emit('reload-rows')">{{ rowLoading ? '正在读取…' : '重新读取表格名单' }}</button>
      <p v-if="rowError" role="alert">{{ rowError }}</p>
      <p v-else-if="rowLoading">正在核对表格姓名和手机号…</p>
      <template v-else>
        <p>已读取 {{ rowSigners.length }} 位签字人</p>
        <div v-if="rowSigners.length" class="selection-toolbar">
          <label class="row-choice">
            <input type="checkbox" aria-label="全选签字人" :checked="allRowsSelected" :indeterminate="rowSignerIds.length > 0 && !allRowsSelected" @change="emit('update:rowSignerIds', ($event.target as HTMLInputElement).checked ? rowSigners.map(s => s.id) : [])" />
            <span>全选</span>
          </label>
          <span>已勾选 {{ rowSignerIds.length }} / {{ rowSigners.length }} 人</span>
        </div>
        <label v-for="(signer,index) in rowSigners" :key="signer.id" class="signer-card row-choice" :class="{ 'row-selected': rowSignerIds.includes(signer.id) }">
          <input type="checkbox" :aria-label="`选择签字人：${signer.name}`" :checked="rowSignerIds.includes(signer.id)" @change="toggleRow(signer.id, ($event.target as HTMLInputElement).checked)" />
          <span>{{ index + 1 }}. {{ signer.name }}　{{ signer.maskedPhone }}</span>
        </label>
        <p v-if="rowSigners.length && !rowSignerIds.length" role="alert">请至少勾选一位签字人</p>
      </template>
    </section>
    <section v-else class="card">
      <h3>签字人列表 <span class="count">（{{ signers.length }}人）</span></h3>
      <div class="signer-list">
        <div v-for="(signer, index) in signers" :key="signer.id" class="signer-card">
          <span class="signer-number">{{ index + 1 }}</span>
          <div class="signer-inputs">
            <label>签字人姓名{{ verifyIdentity ? '' : '（选填）' }}
              <input :value="signer.name" :aria-label="`签字人${index + 1}姓名`" placeholder="请输入签字人姓名" maxlength="100" @input="editSigner(index, 'name', ($event.target as HTMLInputElement).value)" />
            </label>
            <label v-if="verifyIdentity">手机号（必填，用于核对）
              <input type="tel" :value="signer.phone || ''" :aria-label="`签字人${index + 1}手机号`" placeholder="请输入完整11位手机号" maxlength="24" autocomplete="off" @input="editSigner(index, 'phone', ($event.target as HTMLInputElement).value)" />
            </label>
          </div>
        </div>
      </div>
      <p v-if="verifyIdentity">签字时用飞书账号识别，或输入预留手机号核对。启用短信验证时还需输入验证码。</p>
      <p v-else>打开签字链接即可签字，不需要手机号。</p>
    </section>
    <section class="card">
      <h3>表格中的签字入口</h3>
      <label class="entry-auto">
        <input type="checkbox" aria-label="自动生成并写入二维码和链接" :checked="autoCreateEntryFields" @change="emit('update:autoCreateEntryFields', ($event.target as HTMLInputElement).checked)" />
        <span>自动生成并写入二维码和链接</span>
      </label>
      <p v-if="autoCreateEntryFields">点击创建时，自动补齐「签字二维码」附件列和「在线签字」超链接列，已有同名且类型正确的列会直接复用，无需提前建列。</p>
      <template v-else>
      <label>签字二维码列（选填）
        <select :value="qrCodeField" aria-label="签字二维码列" @change="emit('update:qrCodeField', ($event.target as HTMLSelectElement).value)">
          <option value="">不写入二维码</option><option v-for="f in entryFields.filter(f => f.type === 17)" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      <label>在线签字列（选填）
        <select :value="signLinkField" aria-label="在线签字列" @change="emit('update:signLinkField', ($event.target as HTMLSelectElement).value)">
          <option value="">不写入链接</option><option v-for="f in entryFields.filter(f => [1,15].includes(f.type))" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      </template>
      <p>创建后写入本次参与的行，替换所选入口列的原内容；二维码和链接有效期为7天。{{ signMode === 'sequential' ? '本批次所有参与行共用一个二维码和链接；后续人员提前进入可查看本人内容，轮到后自动开放签名。' : signMode === 'multi' ? '参与行写入本批次入口，核对身份后各人独立签署本人的记录。' : '入口写入所选的签字记录。' }}</p>
    </section>
    <section class="card">
      <h3>回写到多维表格</h3>
      <label>签字状态列
        <select :value="statusField" aria-label="签字状态列" @change="emit('update:statusField', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择文本、单选或复选框列</option><option v-for="f in availableFields.filter(f => [1,3,7].includes(f.type))" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      <label>签名图片列
        <select :value="signatureField" aria-label="签名图片列" @change="emit('update:signatureField', ($event.target as HTMLSelectElement).value)">
          <option value="">请选择附件列</option><option v-for="f in availableFields.filter(f => f.type === 17)" :key="f.id" :value="f.name">{{ f.name }}</option>
        </select>
      </label>
      <p>状态支持文本、单选和复选框，签名图片请选择附件列。{{ signMode === 'single' ? '签完写入「已签」并追加签名图片。' : '每人签完，立即在本人那一行写入「已签」并追加签名图片；复选框立即勾选，无需等全员完成。' }}</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { SignMode, Signer, FieldConfig } from '@shared/types'
const props = defineProps<{
  formName: string; signMode: SignMode; verifyIdentity: boolean; signers: Signer[]; batchConfirm: boolean
  statusField: string; signatureField: string; selectedRecordId: string
  qrCodeField: string; signLinkField: string
  autoCreateEntryFields: boolean
  recordOptions: { recordId: string; label: string }[]; availableFields: FieldConfig[]
  rowNameField: string; rowPhoneField: string; rowSigners: Signer[]; rowLoading: boolean; rowError: string
  rowSignerIds: string[]
  rowOrderViews: { id: string; name: string }[]; rowOrderViewId: string
}>()
const emit = defineEmits<{
  (e: 'update:formName', v: string): void
  (e: 'update:signMode', v: SignMode): void
  (e: 'update:verifyIdentity', v: boolean): void
  (e: 'update:batchConfirm', v: boolean): void
  (e: 'update:signers', v: Signer[]): void
  (e: 'update:statusField', v: string): void
  (e: 'update:signatureField', v: string): void
  (e: 'update:qrCodeField', v: string): void
  (e: 'update:signLinkField', v: string): void
  (e: 'update:autoCreateEntryFields', v: boolean): void
  (e: 'update:selectedRecordId', v: string): void
  (e: 'update:rowNameField', v: string): void
  (e: 'update:rowPhoneField', v: string): void
  (e: 'reload-rows'): void
  (e: 'update:rowOrderViewId', v: string): void
  (e: 'update:rowSignerIds', v: string[]): void
}>()
const modes = [
  { key: 'plain', title: '单人签字', desc: '打开即可签字' },
  { key: 'single', title: '单人签字 · 本人信息核对', desc: '飞书识别或手机号验证后签字' },
  { key: 'multi', title: '多人会签', desc: '每行一人，签完立即回写本行' },
  { key: 'sequential', title: '逐级签字', desc: '按表格顺序签，支持整批确认' },
]
const selectedMode = computed(() => props.signMode === 'single' && !props.verifyIdentity ? 'plain' : props.signMode)
const entryFields = computed(() => props.availableFields.filter(f => ![props.statusField, props.signatureField, props.rowNameField, props.rowPhoneField].includes(f.name)))
const allRowsSelected = computed(() => props.rowSigners.length > 0 && props.rowSigners.every(s => props.rowSignerIds.includes(s.id)))
function toggleRow(id: string, checked: boolean): void {
  const chosen = new Set(props.rowSignerIds)
  if (checked) chosen.add(id)
  else chosen.delete(id)
  emit('update:rowSignerIds', props.rowSigners.filter(s => chosen.has(s.id)).map(s => s.id))
}
function newSigner(): Signer { return { id: crypto.randomUUID(), name: '', phone: '' } }
function chooseMode(key: string) {
  const single = key === 'plain' || key === 'single'
  emit('update:signMode', single ? 'single' : key as SignMode)
  emit('update:verifyIdentity', key !== 'plain')
  if (single && props.signers.length !== 1) emit('update:signers', props.signers.slice(0, 1))
  if (!props.signers.length) emit('update:signers', [newSigner()])
}
function editSigner(index: number, key: 'name' | 'phone', value: string) { emit('update:signers', props.signers.map((s, i) => i === index ? { ...s, [key]: value } : s)) }
</script>

<style scoped>
.entry-auto{display:flex;align-items:center;gap:8px;cursor:pointer}.entry-auto input[type=checkbox]{width:18px;height:18px;margin:0;accent-color:#3370ff;flex-shrink:0}
.selection-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px;color:#707887}.row-choice{align-items:center;cursor:pointer;color:#1f2329}.row-choice input[type=checkbox]{display:inline-block;flex-shrink:0;width:18px;height:18px;margin:0;accent-color:#3370ff}.selection-toolbar .row-choice{display:flex;gap:8px}.row-choice.row-selected{background:#edf3ff}
.form-config{display:flex;flex-direction:column;gap:14px}.card{padding:18px;background:#fff;border:1px solid #e5e7eb;border-radius:12px}h3{font-size:15px;margin:0 0 12px;color:#1f2329}.count{color:#7c91b5;font-size:13px;font-weight:400}input,select{box-sizing:border-box;width:100%;min-width:0;padding:10px;border:1px solid #d5d9e0;border-radius:8px;background:#fff;font:inherit;color:#1f2329}input:focus,select:focus{outline:2px solid #b4caff;outline-offset:1px}.modes{display:grid;grid-template-columns:1fr 1fr;gap:10px}.modes button{min-width:0}button{padding:12px;border:1px solid #d5d9e0;border-radius:8px;background:#fff;cursor:pointer;text-align:left}button.active{border-color:#3370ff;background:#edf3ff;color:#245bdb}button:disabled{opacity:.5;cursor:default}small{display:block;margin-top:6px;color:#707887;font-size:12px;line-height:1.5}p{font-size:13px;color:#707887;line-height:1.7}label{display:block;margin:12px 0;font-size:13px;color:#7b8798}input,select{display:block;margin-top:8px}input::placeholder{color:#a8b2c0}.signer-list{display:flex;flex-direction:column;gap:12px}.signer-card{display:flex;align-items:flex-start;position:relative;gap:10px;padding:14px 12px;background:#f6f7f9;border-radius:9px}.signer-number{display:grid;place-items:center;flex-shrink:0;width:23px;height:23px;margin-top:2px;border-radius:50%;background:#3370ff;color:#fff;font-size:13px}.signer-inputs{flex:1;min-width:0;padding-right:18px}.signer-inputs label{margin:0 0 14px}.signer-inputs label:last-child{margin-bottom:0}.signer-inputs input{background:transparent;border-color:transparent;padding-left:8px}.signer-inputs input:focus{background:#fff;border-color:#b4caff}.remove{position:absolute;right:8px;top:12px;border:0;padding:2px 6px;color:#8f959e;font-size:20px}.add{border:0;color:#3370ff;padding:16px 0 4px;font-size:14px}.order{padding:10px;background:#edf3ff;border-radius:8px;color:#245bdb;overflow-wrap:anywhere}@media(max-width:350px){.modes{grid-template-columns:1fr}.card{padding:14px}}
</style>
