<template>
  <div v-if="field.type === 17 && attachments.length" ref="container" class="attachments">
    <div v-for="(file, index) in attachments" :key="index" class="attachment">
      <button v-if="file.image && previews[index] && !failed[index]" class="image-button" type="button" :aria-label="`查看${file.name}`" @click="opened = index">
        <img :src="previews[index]" :alt="file.name" @error="failed[index] = true" />
      </button>
      <button v-else-if="file.image" type="button" class="file-link" :disabled="!failed[index]" @click="loadImage(file, index)">{{ failed[index] ? '图片加载失败，点击重试' : '图片加载中…' }}</button>
      <button v-else type="button" class="file-link" @click="download(file)">{{ file.name }}</button>
    </div>
    <span v-if="downloadError" role="status">{{ downloadError }}</span>
    <dialog ref="previewDialog" class="image-dialog" @click="opened = null" @close="opened = null">
      <button type="button" aria-label="关闭图片" @click="opened = null">关闭</button>
      <img v-if="opened !== null" :src="previews[opened]" :alt="attachments[opened]?.name" />
    </dialog>
  </div>
  <a v-else-if="link" :href="link" target="_blank" rel="noopener noreferrer">{{ text }}</a>
  <span v-else>{{ text }}</span>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { FieldConfig } from '@shared/types'
import { getAttachment } from '../api'

const props = defineProps<{ field: FieldConfig; value: unknown; sessionId: string; recordId: string; signerId: string }>()
interface Attachment { name: string; token: string; image: boolean }
const container = ref<HTMLElement>()
const previewDialog = ref<HTMLDialogElement>()
const previews = ref<Record<number, string>>({})
const failed = ref<Record<number, boolean>>({})
const opened = ref<number | null>(null)
const downloadError = ref('')
const abort = new AbortController()
let observer: IntersectionObserver | undefined
const attachments = computed<Attachment[]>(() => {
  if (props.field.type !== 17 || !Array.isArray(props.value)) return []
  return props.value.filter(v => v && typeof v === 'object').map(v => ({
    name: typeof v.name === 'string' ? v.name : '附件', token: typeof v.file_token === 'string' ? v.file_token : '',
    image: /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i.test(v.type || '') || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(v.name || ''),
  }))
})
function safeLink(value: unknown): string {
  if (typeof value !== 'string') return ''
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : '' } catch { return '' }
}
const link = computed(() => {
  if (!props.value || typeof props.value !== 'object' || Array.isArray(props.value)) return ''
  return safeLink((props.value as Record<string, unknown>).link)
})
function format(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.length ? value.map(format).join(', ') : '-'
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.name === 'string') return obj.name
    return JSON.stringify(value)
  }
  return String(value)
}
const text = computed(() => format(props.value))
async function loadImage(file: Attachment, index: number) {
  failed.value[index] = false
  try {
    const blob = await getAttachment(props.sessionId, props.recordId, props.field.id, file.token, props.signerId, abort.signal)
    if (abort.signal.aborted) return
    if (!/^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(blob.type)) throw new Error('不是图片')
    if (previews.value[index]) URL.revokeObjectURL(previews.value[index])
    previews.value[index] = URL.createObjectURL(blob)
  } catch { if (!abort.signal.aborted) failed.value[index] = true }
}
async function download(file: Attachment) {
  downloadError.value = ''
  try {
    const blob = await getAttachment(props.sessionId, props.recordId, props.field.id, file.token, props.signerId, abort.signal)
    if (abort.signal.aborted) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = file.name; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch { if (!abort.signal.aborted) downloadError.value = '附件加载失败，请重试' }
}
watch(opened, value => { if (value === null) previewDialog.value?.close(); else previewDialog.value?.showModal() })
onMounted(() => {
  if (!container.value) return
  observer = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return
    observer?.disconnect()
    attachments.value.forEach((file, index) => { if (file.image) void loadImage(file, index) })
  })
  observer.observe(container.value)
})
onBeforeUnmount(() => { abort.abort(); observer?.disconnect(); Object.values(previews.value).forEach(URL.revokeObjectURL) })
</script>

<style scoped>
.attachments { display: flex; gap: 6px; max-width: 216px; overflow-x: auto; white-space: normal; }
.attachment { max-width: 100%; flex-shrink: 0; }
.image-button { display: block; border: 1px solid #e5e6eb; border-radius: 4px; background: white; padding: 2px; cursor: zoom-in; }
.image-button img { display: block; width: 100px; height: 52px; object-fit: contain; }
.file-link { color: #3370ff; border: 0; background: transparent; text-align: left; white-space: normal; overflow-wrap: anywhere; cursor: pointer; }
.file-link:disabled { color: #646a73; cursor: default; }
a { color: #3370ff; }
.image-dialog { position: fixed; inset: 0; margin: auto; max-width: 94vw; max-height: 90vh; border: 0; border-radius: 8px; padding: 12px; }
.image-dialog::backdrop { background: rgba(0,0,0,.65); }
.image-dialog img { display: block; max-width: 85vw; max-height: 75vh; object-fit: contain; }
.image-dialog button { display: block; margin-left: auto; margin-bottom: 8px; }
</style>
