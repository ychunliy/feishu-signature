import type { ITable, ISelection, IFieldMeta, IRecord } from '../types/bitable'

export function isBitableAvailable(): boolean {
  try {
    const context = JSON.parse(window.name)
    return window.parent !== window && !!context?.blockTypeId && !!context?.channel
  } catch {
    return false
  }
}

let sdk: Promise<typeof import('@lark-opdev/block-bitable-api')> | undefined
async function getBitable() {
  if (!isBitableAvailable()) throw new Error('请在飞书多维表格中打开插件以读取真实数据')
  sdk ??= import('@lark-opdev/block-bitable-api')
  return (await sdk).bitable
}

export async function getSelection(): Promise<ISelection> {
  const bitable = await getBitable()
  const sel = await bitable.base.getSelection()
  return {
    baseId: sel.baseId || '',
    tableId: sel.tableId || '',
    viewId: sel.viewId || '',
    fieldId: sel.fieldId || '',
    recordId: sel.recordId || '',
  }
}

export async function getTableMetaList(): Promise<{ tableId: string; name: string }[]> {
  const bitable = await getBitable()
  const list = await bitable.base.getTableMetaList()
  return list.map(t => ({ tableId: t.id, name: t.name }))
}

export async function getTableList(): Promise<ITable[]> {
  const bitable = await getBitable()
  const tables = await bitable.base.getTableList()
  return tables.map(t => ({
    tableId: t.id,
    name: '',
    async getFieldMetaList() {
      const list = await t.getFieldMetaList()
      return list.map(f => ({
        id: f.id,
        name: f.name,
        type: f.type as number,
        property: {},
      }))
    },
    async getRecordIdList() {
      return await t.getRecordIdList()
    },
    async getRecords(params?: { pageSize?: number }) {
      const res = await t.getRecords({ pageSize: params?.pageSize ?? 500 })
      return res.records.map(r => ({ recordId: r.recordId, fields: r.fields as Record<string, unknown> }))
    },
    async getRecord(recordId: string) {
      const result = await t.getRecordById(recordId)
      // SDK returns cell values only; preserve the ID used to request this row.
      return { recordId, fields: result.fields as Record<string, unknown> }
    },
    async addRecord(params: { fields: Record<string, unknown> }) {
      return await t.addRecord(params as any)
    },
    async setRecord(recordId: string, params: { fields: Record<string, unknown> }) {
      return await t.setCellValue as any
    },
    async getFieldByName(name: string) {
      return await t.getFieldByName(name)
    },
  } as ITable))
}

export async function getRowOrderViews(tableId: string): Promise<{ id: string; name: string }[]> {
  const bitable = await getBitable()
  const table = (await bitable.base.getTableList()).find(t => t.id === tableId)
  if (!table) throw new Error('找不到当前数据表，请重新读取名单')
  return (await table.getViewMetaList()).filter(v => v.type === 1).map(v => ({ id: v.id, name: v.name }))
}

/** The active view can be the plugin itself; use the chosen grid view. */
export async function getRecordIdsInViewOrder(tableId: string, viewId: string): Promise<string[]> {
  const bitable = await getBitable()
  const table = (await bitable.base.getTableList()).find(t => t.id === tableId)
  if (!table) throw new Error('找不到当前数据表，请重新读取名单')
  const view = await table.getViewById(viewId)
  if (await view.getType() !== 1) throw new Error('请选择表格视图作为签字顺序来源')
  const ids = await view.getVisibleRecordIdList()
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && !!id))]
}

export async function getCurrentTable(): Promise<ITable> {
  const selection = await getSelection()
  const tables = await getTableList()
  const table = tables.find((t) => t.tableId === selection.tableId)
  if (!table) {
    throw new Error(`未找到数据表: ${selection.tableId}`)
  }
  return table
}

export async function getFieldMetaList(): Promise<IFieldMeta[]> {
  const table = await getCurrentTable()
  return await table.getFieldMetaList()
}

export async function getRecordIdList(): Promise<string[]> {
  const table = await getCurrentTable()
  return await table.getRecordIdList()
}

export async function getRecord(recordId: string): Promise<IRecord> {
  const table = await getCurrentTable()
  return await table.getRecord(recordId)
}

export async function checkEditable(): Promise<boolean> {
  const bitable = await getBitable()
  return await bitable.base.isEditable()
}
