/**
 * 飞书 Bitable API 封装
 * 基础 URL: https://open.feishu.cn/open-apis/bitable/v1
 */
import fs from 'fs';
import path from 'path';

const BITABLE_BASE_URL = 'https://open.feishu.cn/open-apis/bitable/v1';
const DRIVE_BASE_URL = 'https://open.feishu.cn/open-apis/drive/v1';

/** 飞书 API 响应基础结构 */
interface FeishuResponse<T = unknown> {
  code: number;
  msg: string;
  data: T;
}

/** 飞书记录结构 */
interface FeishuRecord {
  record_id: string;
  fields: Record<string, unknown>;
}

/** Only safe diagnostics are sent to the browser; never return Feishu response bodies. */
export class RecordReadError extends Error {
  constructor(public readonly feishuCode?: number, public readonly httpStatus?: number) {
    super(`飞书记录读取失败${feishuCode !== undefined ? `（错误码 ${feishuCode}）` : ''}${httpStatus ? `，HTTP ${httpStatus}` : ''}`);
  }
}

/**
 * 获取单条记录
 * @param accessToken 飞书 access_token
 * @param appToken   Bitable app_token
 * @param tableId    数据表 ID
 * @param recordId   记录 ID
 * @returns 字段数据对象 (key 为字段名)
 */
export async function getRecord(
  accessToken: string,
  appToken: string,
  tableId: string,
  recordId: string
): Promise<Record<string, unknown>> {
  const url = `${BITABLE_BASE_URL}/apps/${appToken}/tables/${tableId}/records/${recordId}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  });

  if (!res.ok) {
    const result = await res.json().catch(() => ({})) as { code?: number };
    throw new RecordReadError(result.code, res.status);
  }

  const json = (await res.json()) as FeishuResponse<{ record: FeishuRecord }>;

  if (json.code !== 0) {
    throw new RecordReadError(json.code);
  }

  return json.data?.record?.fields ?? {};
}

/** Download only after the caller has checked the file belongs to a visible record field. */
export async function downloadRecordAttachment(accessToken: string, tableId: string, recordId: string, fieldId: string, fileToken: string): Promise<Buffer> {
  const url = new URL(`${DRIVE_BASE_URL}/medias/${encodeURIComponent(fileToken)}/download`);
  url.searchParams.set('extra', JSON.stringify({ bitablePerm: { tableId, attachments: { [fieldId]: { [recordId]: [fileToken] } } } }));
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.body) throw new Error('附件暂时无法加载');
  const maxSize = 20 * 1024 * 1024;
  if (Number(response.headers.get('content-length')) > maxSize) {
    await response.body.cancel();
    throw new Error('附件超过20MB，请在飞书表格中查看');
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxSize) throw new Error('附件超过20MB，请在飞书表格中查看');
      chunks.push(Buffer.from(part.value));
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(chunks);
}

/**
 * 更新记录字段
 * @param accessToken 飞书 access_token
 * @param appToken   Bitable app_token
 * @param tableId    数据表 ID
 * @param recordId   记录 ID
 * @param fields     要更新的字段数据
 */
export async function updateRecord(
  accessToken: string,
  appToken: string,
  tableId: string,
  recordId: string,
  fields: Record<string, unknown>
): Promise<void> {
  const url = `${BITABLE_BASE_URL}/apps/${appToken}/tables/${tableId}/records/${recordId}`;

  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`更新记录失败: HTTP ${res.status} ${text}`);
  }

  const json = (await res.json()) as FeishuResponse;

  if (json.code !== 0) {
    throw new Error(`更新记录失败: ${json.msg}`);
  }
}

/**
 * 上传文件到飞书云空间并回写到 Bitable 附件字段
 *
 * 流程:
 *   1. 调用 /drive/v1/medias/upload_all 上传文件，获取 file_token
 *   2. 调用 bitable 更新接口将 file_token 写入指定字段
 *
 * @param accessToken 飞书 access_token
 * @param appToken   Bitable app_token (用作 parent_node)
 * @param tableId    数据表 ID
 * @param recordId   记录 ID
 * @param fieldName  附件字段名称
 * @param filePath   本地文件路径
 * @returns 上传后的 file_token
 */
export async function uploadFile(
  accessToken: string,
  appToken: string,
  tableId: string,
  recordId: string,
  fieldName: string,
  filePath: string
): Promise<string> {
  const fileBuffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  const fileToken = await uploadMedia(accessToken, appToken, fileName, fileBuffer);

  // 保留之前签字人的附件；调用方按记录串行执行，避免并发覆盖。
  const existing = (await getRecord(accessToken, appToken, tableId, recordId))[fieldName];
  const files = Array.isArray(existing) ? existing.filter(f => f && typeof f.file_token === 'string').map(f => ({ file_token: f.file_token })) : [];
  await updateRecord(accessToken, appToken, tableId, recordId, {
    [fieldName]: [...files, { file_token: fileToken }],
  });

  return fileToken;
}

/** 上传内存中的图片素材，不修改表格单元格。 */
export async function uploadMedia(accessToken: string, appToken: string, fileName: string, fileBuffer: Buffer): Promise<string> {
  const fileSize = fileBuffer.length;

  const formData = new FormData();
  formData.append('file_name', fileName);
  formData.append('parent_type', 'bitable_image');
  formData.append('parent_node', appToken);
  formData.append('size', String(fileSize));
  formData.append('file', new Blob([fileBuffer]), fileName);

  const uploadRes = await fetch(`${DRIVE_BASE_URL}/medias/upload_all`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: formData,
  });

  if (!uploadRes.ok) {
    const text = await uploadRes.text().catch(() => '');
    throw new Error(`上传文件失败: HTTP ${uploadRes.status} ${text}`);
  }

  const uploadJson = (await uploadRes.json()) as FeishuResponse<{
    file_token: string;
  }>;

  if (uploadJson.code !== 0) {
    throw new Error(`上传文件失败: ${uploadJson.msg}`);
  }

  const fileToken = uploadJson.data?.file_token;
  if (!fileToken || typeof fileToken !== 'string') throw new Error('上传文件未返回有效素材标识');
  return fileToken;
}

/**
 * 获取数据表的字段列表 (含字段类型)
 * @param accessToken 飞书 access_token
 * @param appToken   Bitable app_token
 * @param tableId    数据表 ID
 * @returns 字段列表 [{ field_name, field_id, type }]
 */
/** 新建签字入口列；调用方负责复用已有列和校验字段类型。 */
export async function createField(
  accessToken: string,
  appToken: string,
  tableId: string,
  fieldName: string,
  type: 15 | 17
): Promise<void> {
  const res = await fetch(`${BITABLE_BASE_URL}/apps/${appToken}/tables/${tableId}/fields`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ field_name: fieldName, type }),
  });
  const json = await res.json().catch(() => ({})) as Partial<FeishuResponse>;
  if (!res.ok || json.code !== 0) {
    throw new Error(`无法自动创建「${fieldName}」列${typeof json.code === 'number' ? `（飞书错误码 ${json.code}）` : ''}，请检查应用的新增字段权限及表格编辑权限，或手动建列后重试`);
  }
}

export async function getFields(
  accessToken: string,
  appToken: string,
  tableId: string
): Promise<Array<{ field_name: string; field_id: string; type: number }>> {
  const result: Array<{ field_name: string; field_id: string; type: number }> = [];
  let pageToken = '';
  const seen = new Set<string>();
  do {
    const url = `${BITABLE_BASE_URL}/apps/${appToken}/tables/${tableId}/fields?page_size=100${pageToken ? '&page_token=' + encodeURIComponent(pageToken) : ''}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`获取字段列表失败: HTTP ${res.status} ${text}`);
    }

    const json = (await res.json()) as FeishuResponse<{
      items: Array<{ field_name: string; field_id: string; type: number }>;
      has_more?: boolean;
      page_token?: string;
    }>;

    if (json.code !== 0) {
      throw new Error(`获取字段列表失败: ${json.msg}`);
    }

    result.push(...(json.data?.items ?? []));
    if (!json.data?.has_more) return result;
    const next = json.data.page_token;
    if (!next || seen.has(next)) throw new Error('字段列表分页无效，请重新读取表格');
    seen.add(next);
    pageToken = next;
  } while (true);
}

/**
 * 批量获取记录 (用于一次性获取多条记录数据)
 * @param accessToken 飞书 access_token
 * @param appToken   Bitable app_token
 * @param tableId    数据表 ID
 * @param recordIds  记录 ID 列表
 * @returns Map<recordId, fields>
 */
export async function batchGetRecords(
  accessToken: string,
  appToken: string,
  tableId: string,
  recordIds: string[]
): Promise<Map<string, Record<string, unknown>>> {
  const url = `${BITABLE_BASE_URL}/apps/${appToken}/tables/${tableId}/records/batch_get`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ records: recordIds }),
  });

  if (!res.ok) {
    throw new Error(`批量获取记录失败: HTTP ${res.status}`);
  }

  const json = (await res.json()) as FeishuResponse<{
    records: FeishuRecord[];
  }>;

  if (json.code !== 0) {
    throw new Error(`批量获取记录失败: ${json.msg}`);
  }

  const result = new Map<string, Record<string, unknown>>();
  for (const record of json.data?.records ?? []) {
    result.set(record.record_id, record.fields);
  }

  return result;
}
