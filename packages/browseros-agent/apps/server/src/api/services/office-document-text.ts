import {
  isOfficeMediaType,
  MAX_FILE_TEXT_BYTES,
  MAX_OFFICE_CELLS,
  MAX_OFFICE_DOCUMENT_BYTES,
  MAX_OFFICE_SHEET_ROWS,
  MAX_OFFICE_SHEETS,
  OFFICE_MEDIA_TYPES,
} from '@browseros/shared/constants/attachments'

export class OfficeDocumentError extends Error {}

interface XlsxRange {
  s: { r: number; c: number }
  e: { r: number; c: number }
}

interface XlsxSheet {
  '!ref'?: string
  '!fullref'?: string
}

interface XlsxModule {
  read(
    data: Uint8Array,
    options: Record<string, unknown>,
  ): {
    SheetNames: string[]
    Sheets: Record<string, XlsxSheet | undefined>
  }
  utils: {
    decode_range(ref: string): XlsxRange
    sheet_to_csv(sheet: XlsxSheet, options: Record<string, unknown>): string
  }
}

/** Office 二进制只在本地服务解析；下游附件仍使用已有的 UTF-8 文本协议。 */
export async function extractOfficeDocumentText(
  bytes: Uint8Array,
  mediaType: string,
): Promise<string> {
  if (!isOfficeMediaType(mediaType))
    throw new OfficeDocumentError('不支持此文档格式。')
  if (bytes.byteLength > MAX_OFFICE_DOCUMENT_BYTES)
    throw new OfficeDocumentError('Word、Excel 文件不能超过 20 MB。')
  const isLegacy =
    mediaType === OFFICE_MEDIA_TYPES.doc || mediaType === OFFICE_MEDIA_TYPES.xls
  const signature = Buffer.from(bytes.subarray(0, 8)).toString('hex')
  if (
    isLegacy
      ? signature !== 'd0cf11e0a1b11ae1'
      : !signature.startsWith('504b0304')
  ) {
    throw new OfficeDocumentError('文件内容与扩展名不符，或文件已损坏。')
  }

  let text: string
  try {
    text =
      mediaType === OFFICE_MEDIA_TYPES.doc ||
      mediaType === OFFICE_MEDIA_TYPES.docx
        ? await extractWord(bytes)
        : await extractExcel(bytes)
  } catch (cause) {
    if (cause instanceof OfficeDocumentError) throw cause
    throw new OfficeDocumentError('文档解析失败，请确认文件完整且未加密。')
  }
  text = text.replaceAll('\u0000', '').trim()
  if (!text) throw new OfficeDocumentError('文档中没有可读取的文字或表格数据。')
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_TEXT_BYTES) {
    throw new OfficeDocumentError('文档提取的内容超过 1 MB，请拆分后添加。')
  }
  return text
}

async function extractWord(bytes: Uint8Array): Promise<string> {
  const { default: WordExtractor } = await import('word-extractor')
  const document = await new WordExtractor().extract(Buffer.from(bytes))
  return [document.getBody(), document.getFootnotes(), document.getEndnotes()]
    .filter(Boolean)
    .join('\n\n')
}

async function extractExcel(bytes: Uint8Array): Promise<string> {
  const { read, utils } = (await import('xlsx')) as unknown as XlsxModule
  const workbook = read(bytes, {
    type: 'array',
    sheetRows: MAX_OFFICE_SHEET_ROWS + 1,
    cellHTML: false,
    cellFormula: false,
    bookVBA: false,
    dateNF: 'yyyy-mm-dd',
  })
  if (workbook.SheetNames.length > MAX_OFFICE_SHEETS)
    throw new OfficeDocumentError('工作表过多，请拆分后添加。')
  let totalCells = 0
  const sections: string[] = []
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]
    if (!sheet?.['!ref']) continue
    const range = utils.decode_range(sheet['!fullref'] ?? sheet['!ref'])
    if (range.e.r >= MAX_OFFICE_SHEET_ROWS)
      throw new OfficeDocumentError('工作表超过 10000 行，请拆分后添加。')
    totalCells += (range.e.r - range.s.r + 1) * (range.e.c - range.s.c + 1)
    if (totalCells > MAX_OFFICE_CELLS)
      throw new OfficeDocumentError('表格数据过多，请拆分后添加。')
    const csv = utils.sheet_to_csv(sheet, { blankrows: false })
    if (csv.trim()) sections.push(`工作表：${name}\n${csv}`)
    if (Buffer.byteLength(sections.join('\n\n'), 'utf8') > MAX_FILE_TEXT_BYTES)
      throw new OfficeDocumentError('文档提取的内容超过 1 MB，请拆分后添加。')
  }
  return sections.join('\n\n')
}
