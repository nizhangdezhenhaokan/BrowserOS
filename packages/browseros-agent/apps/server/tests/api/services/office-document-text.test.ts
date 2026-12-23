import { describe, expect, it } from 'bun:test'
import { OFFICE_MEDIA_TYPES } from '@browseros/shared/constants/attachments'
import { utils, write } from 'xlsx'
import {
  extractOfficeDocumentText,
  OfficeDocumentError,
} from '../../../src/api/services/office-document-text'

describe('office document text extraction', () => {
  it('extracts worksheet data from an XLSX buffer', async () => {
    const workbook = utils.book_new()
    const worksheet = utils.aoa_to_sheet([
      ['Category', 'Amount'],
      ['Office', 12],
    ])
    utils.book_append_sheet(workbook, worksheet, 'Budget')
    const bytes = write(workbook, {
      bookType: 'xlsx',
      type: 'buffer',
    }) as Uint8Array

    const text = await extractOfficeDocumentText(
      new Uint8Array(bytes),
      OFFICE_MEDIA_TYPES.xlsx,
    )

    expect(text).toContain('Budget')
    expect(text).toContain('Category,Amount')
    expect(text).toContain('Office,12')
  })

  it('rejects PDF data because PDF is not a supported upload type', async () => {
    await expect(
      extractOfficeDocumentText(
        new TextEncoder().encode('%PDF-1.7'),
        'application/pdf',
      ),
    ).rejects.toBeInstanceOf(OfficeDocumentError)
  })

  it('rejects office files whose contents do not match their extension', async () => {
    await expect(
      extractOfficeDocumentText(
        new TextEncoder().encode('plain text'),
        OFFICE_MEDIA_TYPES.docx,
      ),
    ).rejects.toBeInstanceOf(OfficeDocumentError)
  })
})
