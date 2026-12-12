import Papa from 'papaparse';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import {
  CustomerImportCandidate,
  CustomerImportConflictResolution,
  CustomerImportPreview,
  CustomerImportPreviewItem,
  CustomerImportResult,
  CustomerRecord,
  CustomerStatus,
  CustomerVisitRecord,
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../types';
import {
  emitCustomersChanged,
  getAllCustomers,
  getAllVisits,
  migrateCustomersToVisitsDB,
  normalizeCustomerMobile,
  registerCustomer,
  updateCustomerAuthorized,
} from './customerStorage';
import { isAndroidNative } from './platform';

const CUSTOMER_EXPORT_FORMAT_ID = 'id-studio-customers-export';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const BROWSER_REVOKE_DELAY_MS = 2000;

export const CUSTOMER_EXPORT_CSV_COLUMNS = [
  'name',
  'mobile_number',
  'entry_time_ist',
  'business_date',
  'visit_count',
] as const;

export interface CustomerExportDeliveryResult {
  fileName: string;
  totalExported: number;
  deliveryMethod: 'browser-download' | 'android-documents-share' | 'android-documents';
  message: string;
}

export interface VisitCsvBuildResult {
  content: string;
  rowsWritten: number;
  filteredCount: number;
}

function formatExportDateYmdIST(date: Date = new Date()): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatEntryTimeIST(timestampOrDate: string | Date): string {
  if (!timestampOrDate) return '';
  const d = timestampOrDate instanceof Date ? timestampOrDate : new Date(timestampOrDate);
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${dd}-${mm}-${yyyy} ${hh}:${min}`;
}

export function formatFallbackDisplayMobile(normalizedMobile: string): string {
  const clean = (normalizedMobile || '').trim();
  if (/^[6-9]\d{9}$/.test(clean)) {
    return `+91 ${clean.slice(0, 5)} ${clean.slice(5)}`;
  }
  return clean;
}

export function buildCustomerExportFileName(
  selectedBusinessDate?: string,
  exportedAt: Date = new Date()
): string {
  const cleanDate = (selectedBusinessDate || '').trim();
  const scope = cleanDate && cleanDate !== 'all' ? cleanDate : 'all';
  return `customers_${scope}_${formatExportDateYmdIST(exportedAt)}.csv`;
}

export function filterVisitsForExport(
  visits: CustomerVisitRecord[],
  selectedBusinessDate?: string
): CustomerVisitRecord[] {
  const cleanDate = (selectedBusinessDate || '').trim();
  if (!cleanDate || cleanDate === 'all') {
    return [...visits];
  }
  return visits.filter((v) => (v.businessDate || '').trim() === cleanDate);
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Builds the UTF-8 BOM CSV for Connect IQ visits with exact columns:
 * name, mobile_number, entry_time_ist, business_date, visit_count.
 * - Uses each visit's stored name and stored businessDate (never recomputes businessDate).
 * - visit_count is the customer's total visit count across ALL dates in allVisits, counted at export time.
 * - Sorted chronologically ascending by registrationDate (identical to entry_time_ist ascending in fixed UTC+05:30).
 */
export function buildVisitExportCsv(
  allVisits: CustomerVisitRecord[],
  customers: CustomerRecord[],
  selectedBusinessDate?: string
): VisitCsvBuildResult {
  const mobileDisplayByKey = new Map<string, string>();
  for (const c of customers) {
    const display = c.displayMobile || c.mobileRaw || c.normalizedMobile;
    if (c.id) mobileDisplayByKey.set(`id:${c.id}`, display);
    if (c.normalizedMobile) mobileDisplayByKey.set(`mob:${c.normalizedMobile}`, display);
  }

  const visitCountsByKey = new Map<string, number>();
  for (const v of allVisits) {
    const key = v.normalized_mobile || v.customer_id;
    visitCountsByKey.set(key, (visitCountsByKey.get(key) || 0) + 1);
  }

  const filtered = filterVisitsForExport(allVisits, selectedBusinessDate);
  const sorted = filtered.sort(
    (a, b) =>
      (new Date(a.registrationDate || a.createdAt).getTime() || 0) -
      (new Date(b.registrationDate || b.createdAt).getTime() || 0)
  );

  const headerLine = CUSTOMER_EXPORT_CSV_COLUMNS.join(',');
  const dataLines = sorted.map((v) => {
    const displayMobile =
      mobileDisplayByKey.get(`id:${v.customer_id}`) ||
      mobileDisplayByKey.get(`mob:${v.normalized_mobile}`) ||
      formatFallbackDisplayMobile(v.normalized_mobile);
    const countKey = v.normalized_mobile || v.customer_id;
    const totalVisits = visitCountsByKey.get(countKey) || 1;
    return [
      escapeCsvCell(v.name),
      escapeCsvCell(displayMobile),
      escapeCsvCell(formatEntryTimeIST(v.registrationDate || v.createdAt)),
      escapeCsvCell(v.businessDate || ''),
      escapeCsvCell(totalVisits),
    ].join(',');
  });

  const csvBody = [headerLine, ...dataLines].join('\r\n');
  return {
    content: '\uFEFF' + csvBody,
    rowsWritten: dataLines.length,
    filteredCount: filtered.length,
  };
}

function stringToBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function formatExportMessage(params: {
  rowsWritten: number;
  isAllScope: boolean;
  cleanScope: string;
  fileName: string;
  delivery: 'browser' | 'android-share-docs' | 'android-share' | 'android-docs';
}): string {
  const { rowsWritten, isAllScope, cleanScope, fileName, delivery } = params;
  const emptyPrefix = isAllScope
    ? 'No visits found.'
    : `No visits found for ${cleanScope}.`;
  const countLabel = `${rowsWritten} ${rowsWritten === 1 ? 'visit' : 'visits'}`;

  if (delivery === 'android-share-docs') {
    return rowsWritten === 0
      ? `${emptyPrefix} Exported header-only file to Documents/ID_STUDIO_Customers/${fileName} (0 rows) and opened share sheet.`
      : `Exported ${countLabel} to Documents/ID_STUDIO_Customers/${fileName} and opened share sheet.`;
  }
  if (delivery === 'android-share') {
    return rowsWritten === 0
      ? `${emptyPrefix} Exported header-only file ${fileName} (0 rows) via Android share sheet.`
      : `Exported ${countLabel} (${fileName}) via Android share sheet.`;
  }
  if (delivery === 'android-docs') {
    return rowsWritten === 0
      ? `${emptyPrefix} Exported header-only file to Documents/ID_STUDIO_Customers/${fileName} (0 rows).`
      : `Exported ${countLabel} to Documents/ID_STUDIO_Customers/${fileName}.`;
  }
  return rowsWritten === 0
    ? `${emptyPrefix} Downloaded header-only file ${fileName} (0 rows).`
    : `Downloaded ${fileName} (${countLabel}).`;
}

export async function exportCustomersFile(
  selectedBusinessDate?: string
): Promise<CustomerExportDeliveryResult> {
  const cleanScope = (selectedBusinessDate || '').trim();
  const isAllScope = !cleanScope || cleanScope === 'all';

  await migrateCustomersToVisitsDB();
  const [allVisits, allCustomers] = await Promise.all([getAllVisits(), getAllCustomers()]);
  const fileName = buildCustomerExportFileName(selectedBusinessDate);
  const { content, rowsWritten, filteredCount } = buildVisitExportCsv(
    allVisits,
    allCustomers,
    selectedBusinessDate
  );
  const mimeType = 'text/csv;charset=utf-8';
  const countLabel = `${rowsWritten} ${rowsWritten === 1 ? 'visit' : 'visits'}`;

  console.info('[Connect IQ Export]', {
    scope: isAllScope ? 'all' : cleanScope,
    totalRecordsFromIndexedDB: allVisits.length,
    totalCustomersFromIndexedDB: allCustomers.length,
    recordsAfterFiltering: filteredCount,
    rowsWritten,
    contentLength: content.length,
    fileName,
  });

  if (isAndroidNative()) {
    const base64Data = stringToBase64Utf8(content);
    let savedToDocuments = false;
    try {
      await Filesystem.mkdir({
        path: 'ID_STUDIO_Customers',
        directory: Directory.Documents,
        recursive: true,
      }).catch(() => {});
      await Filesystem.writeFile({
        path: `ID_STUDIO_Customers/${fileName}`,
        data: base64Data,
        directory: Directory.Documents,
        recursive: true,
      });
      savedToDocuments = true;
    } catch {
      savedToDocuments = false;
    }

    const cacheWrite = await Filesystem.writeFile({
      path: fileName,
      data: base64Data,
      directory: Directory.Cache,
    });

    try {
      await Share.share({
        title: fileName,
        text: `BSM Connect IQ Export (${countLabel})`,
        url: cacheWrite.uri,
        dialogTitle: 'Share CSV Customer Export',
      });
      return {
        fileName,
        totalExported: rowsWritten,
        deliveryMethod: 'android-documents-share',
        message: formatExportMessage({
          rowsWritten,
          isAllScope,
          cleanScope,
          fileName,
          delivery: savedToDocuments ? 'android-share-docs' : 'android-share',
        }),
      };
    } catch (shareErr) {
      if (savedToDocuments) {
        return {
          fileName,
          totalExported: rowsWritten,
          deliveryMethod: 'android-documents',
          message: formatExportMessage({
            rowsWritten,
            isAllScope,
            cleanScope,
            fileName,
            delivery: 'android-docs',
          }),
        };
      }
      throw shareErr;
    }
  }

  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentNode) {
      a.parentNode.removeChild(a);
    }
    URL.revokeObjectURL(url);
  }, BROWSER_REVOKE_DELAY_MS);

  return {
    fileName,
    totalExported: rowsWritten,
    deliveryMethod: 'browser-download',
    message: formatExportMessage({
      rowsWritten,
      isAllScope,
      cleanScope,
      fileName,
      delivery: 'browser',
    }),
  };
}

function normKey(key: string): string {
  return String(key || '')
    .toLowerCase()
    .replace(/[\s_\-./]+/g, '');
}

function pickField(record: Record<string, any>, aliases: string[]): unknown {
  const map = new Map<string, any>();
  for (const [k, v] of Object.entries(record)) {
    map.set(normKey(k), v);
  }
  for (const alias of aliases) {
    const found = map.get(normKey(alias));
    if (found !== undefined && found !== null && String(found).trim() !== '') {
      return found;
    }
  }
  return undefined;
}

function parseStatus(val: unknown): CustomerStatus {
  const clean = String(val || '').trim().toLowerCase();
  if (clean === 'inactive' || clean === 'disabled' || clean === '0' || clean === 'false') {
    return 'inactive';
  }
  return 'active';
}

function parseConsent(val: unknown): WhatsAppConsentStatus {
  const clean = String(val || '').trim().toLowerCase();
  if (
    clean === 'yes' ||
    clean === 'true' ||
    clean === '1' ||
    clean === 'y' ||
    clean === 'opted_in' ||
    clean === 'consented' ||
    clean === 'given'
  ) {
    return 'yes';
  }
  if (clean === 'unknown') {
    return 'unknown';
  }
  return 'no';
}

function parseChannelStatus(val: unknown): WhatsAppChannelStatus {
  const clean = String(val || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (clean === 'following' || clean === 'yes' || clean === 'subscribed') return 'following';
  if (clean === 'not_following' || clean === 'no' || clean === 'unfollowed') return 'not_following';
  return 'unknown';
}

function parseGroupStatus(val: unknown): WhatsAppGroupStatus {
  const clean = String(val || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (clean === 'joined' || clean === 'yes' || clean === 'member') return 'joined';
  if (clean === 'not_joined' || clean === 'no' || clean === 'left') return 'not_joined';
  return 'unknown';
}

function parseIsoOrFallback(val: unknown, fallbackIso: string): string {
  if (!val) return fallbackIso;
  const str = String(val).trim();
  if (!str) return fallbackIso;
  const d = new Date(str);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  // Support DD/MM/YYYY
  const ddmmyyyy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(str);
  if (ddmmyyyy) {
    const dt = new Date(
      Number(ddmmyyyy[3]),
      Number(ddmmyyyy[2]) - 1,
      Number(ddmmyyyy[1]),
      12,
      0,
      0
    );
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  return fallbackIso;
}

export interface ParsedCustomerFileRaw {
  fileType: 'json' | 'csv';
  records: Array<{ rowNumber: number; raw: Record<string, any> }>;
}

export function parseCustomerImportContent(
  content: string,
  fileName: string
): ParsedCustomerFileRaw {
  const trimmed = (content || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('The selected customer file is empty.');
  }

  const lowerName = fileName.toLowerCase();
  const looksJson = lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[');

  if (looksJson) {
    let parsed: any;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Invalid JSON file. Please select a valid Connect IQ JSON export.');
    }

    let arr: any[] | null = null;
    if (Array.isArray(parsed)) {
      arr = parsed;
    } else if (parsed && typeof parsed === 'object') {
      if (parsed.format && parsed.format !== CUSTOMER_EXPORT_FORMAT_ID) {
        throw new Error(
          `Unsupported JSON format "${parsed.format}". Full device backup ZIPs must be restored from Settings → Data Safety, not Customer Import.`
        );
      }
      if (Array.isArray(parsed.customers)) {
        arr = parsed.customers;
      }
    }

    if (!arr) {
      throw new Error('Customer JSON must contain a "customers" array.');
    }

    return {
      fileType: 'json',
      records: arr.map((item, idx) => ({
        rowNumber: idx + 1,
        raw: item && typeof item === 'object' ? item : {},
      })),
    };
  }

  // CSV parsing
  const csvResult = Papa.parse<Record<string, any>>(trimmed, {
    header: true,
    skipEmptyLines: true,
    transformHeader: (h) => String(h || '').trim(),
  });

  if (csvResult.errors && csvResult.errors.length > 0 && (!csvResult.data || csvResult.data.length === 0)) {
    throw new Error(`CSV parsing failed: ${csvResult.errors[0].message}`);
  }

  const fields = (csvResult.meta?.fields || []).map(normKey);
  const hasNameCol = fields.some((f) => ['name', 'customername', 'fullname'].includes(f));
  const hasMobileCol = fields.some((f) =>
    ['normalizedmobile', 'mobilenumber', 'mobile', 'phone', 'phonenumber', 'contact', 'whatsapp'].includes(f)
  );
  if (!hasNameCol && !hasMobileCol) {
    throw new Error(
      'CSV file is missing Customer Name or Mobile Number columns. Expected columns like name, mobile_number.'
    );
  }

  return {
    fileType: 'csv',
    records: (csvResult.data || []).map((raw, idx) => ({
      rowNumber: idx + 2, // 1-indexed accounting for header row
      raw: raw || {},
    })),
  };
}

export async function parseCustomerImportFile(file: File): Promise<ParsedCustomerFileRaw> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith('.json') && !lower.endsWith('.csv')) {
    throw new Error('Only .json and .csv customer files are supported here.');
  }
  const text = await file.text();
  return parseCustomerImportContent(text, file.name);
}

function detectConflicts(
  existing: CustomerRecord,
  candidate: CustomerImportCandidate
): string[] {
  const diffs: string[] = [];
  if (candidate.name.trim().toLowerCase() !== existing.name.trim().toLowerCase()) {
    diffs.push(`Name ("${existing.name}" vs "${candidate.name}")`);
  } else if (candidate.name.trim() !== existing.name.trim()) {
    diffs.push(`Name casing ("${existing.name}" vs "${candidate.name}")`);
  }
  if (candidate.status !== existing.status) {
    diffs.push(`Status (${existing.status} vs ${candidate.status})`);
  }
  if (candidate.whatsappConsent !== existing.whatsappConsent) {
    diffs.push(`WhatsApp Consent (${existing.whatsappConsent} vs ${candidate.whatsappConsent})`);
  }
  if (candidate.whatsappChannelStatus !== existing.whatsappChannelStatus) {
    diffs.push(`Channel Status (${existing.whatsappChannelStatus} vs ${candidate.whatsappChannelStatus})`);
  }
  if (candidate.whatsappGroupStatus !== existing.whatsappGroupStatus) {
    diffs.push(`Group Status (${existing.whatsappGroupStatus} vs ${candidate.whatsappGroupStatus})`);
  }
  if ((candidate.notes || '').trim() !== (existing.notes || '').trim()) {
    diffs.push('Notes differ');
  }
  if (candidate.id && candidate.id !== existing.id) {
    diffs.push(`Customer ID (${existing.id} vs ${candidate.id})`);
  }
  return diffs;
}

export function previewCustomerImport(
  parsed: ParsedCustomerFileRaw,
  existingCustomers: CustomerRecord[],
  fileName: string
): CustomerImportPreview {
  const byMobile = new Map<string, CustomerRecord>();
  const byId = new Map<string, CustomerRecord>();
  for (const c of existingCustomers) {
    byMobile.set(c.normalizedMobile, c);
    byId.set(c.id, c);
  }

  const seenMobilesInFile = new Set<string>();
  const items: CustomerImportPreviewItem[] = [];
  const nowIso = new Date().toISOString();

  let newCustomersCount = 0;
  let existingCustomersCount = 0;
  let duplicateRecordsInFileCount = 0;
  let conflictsCount = 0;
  let invalidRecordsCount = 0;

  for (const entry of parsed.records) {
    const raw = entry.raw;
    const rawId = pickField(raw, ['id', 'customer_id', 'customerId']);
    const rawName = pickField(raw, ['name', 'customer_name', 'customerName', 'full_name']);
    const rawMobile = pickField(raw, [
      'normalizedMobile',
      'normalized_mobile',
      'mobileRaw',
      'mobile_number',
      'mobile',
      'phone',
      'phone_number',
      'contact',
      'displayMobile',
    ]);

    const name = rawName !== undefined ? String(rawName).trim() : '';
    const norm = normalizeCustomerMobile(rawMobile);

    if (!name || !norm.isValid) {
      invalidRecordsCount++;
      const reason = !name
        ? 'Missing customer name'
        : norm.error || 'Invalid mobile number';
      items.push({
        rowKey: `row_${entry.rowNumber}_invalid`,
        rowNumber: entry.rowNumber,
        rowStatus: 'invalid',
        reason,
        rawInput: raw,
      });
      continue;
    }

    if (seenMobilesInFile.has(norm.normalizedMobile)) {
      duplicateRecordsInFileCount++;
      items.push({
        rowKey: `row_${entry.rowNumber}_dup`,
        rowNumber: entry.rowNumber,
        rowStatus: 'in_file_duplicate',
        reason: `Duplicate mobile ${norm.displayMobile} within uploaded file`,
        rawInput: raw,
      });
      continue;
    }
    seenMobilesInFile.add(norm.normalizedMobile);

    const rawConsent = pickField(raw, ['whatsappConsent', 'whatsapp_consent', 'consent']);
    const whatsappConsent = parseConsent(rawConsent);
    const rawConsentDate = pickField(raw, ['consentDate', 'consent_date']);
    const consentDate =
      whatsappConsent === 'yes'
        ? parseIsoOrFallback(rawConsentDate, nowIso)
        : rawConsentDate
        ? parseIsoOrFallback(rawConsentDate, nowIso)
        : null;

    const candidate: CustomerImportCandidate = {
      rowNumber: entry.rowNumber,
      id: rawId ? String(rawId).trim() : undefined,
      name,
      mobileRaw: norm.rawInput || norm.normalizedMobile,
      normalizedMobile: norm.normalizedMobile,
      displayMobile: norm.displayMobile,
      status: parseStatus(pickField(raw, ['status', 'customer_status'])),
      registrationDate: parseIsoOrFallback(
        pickField(raw, ['registrationDate', 'registration_date', 'createdAt', 'created_at']),
        nowIso
      ),
      registrationSource:
        String(
          pickField(raw, ['registrationSource', 'registration_source', 'source']) || 'imported'
        ).trim() || 'imported',
      whatsappConsent,
      consentDate,
      consentSource:
        String(pickField(raw, ['consentSource', 'consent_source']) || 'imported').trim() ||
        'imported',
      whatsappChannelStatus: parseChannelStatus(
        pickField(raw, ['whatsappChannelStatus', 'whatsapp_channel_status', 'channel_status'])
      ),
      whatsappGroupStatus: parseGroupStatus(
        pickField(raw, ['whatsappGroupStatus', 'whatsapp_group_status', 'group_status'])
      ),
      notes: pickField(raw, ['notes', 'customer_notes', 'remarks'])
        ? String(pickField(raw, ['notes', 'customer_notes', 'remarks'])).trim()
        : undefined,
    };

    const existingByMobile = byMobile.get(candidate.normalizedMobile);
    if (existingByMobile) {
      existingCustomersCount++;
      const conflictFields = detectConflicts(existingByMobile, candidate);
      if (conflictFields.length > 0) {
        conflictsCount++;
        items.push({
          rowKey: `row_${entry.rowNumber}_${candidate.normalizedMobile}`,
          rowNumber: entry.rowNumber,
          rowStatus: 'conflict',
          reason: `Existing mobile ${candidate.displayMobile} has differing fields: ${conflictFields.join(', ')}`,
          candidate,
          existingCustomer: existingByMobile,
          conflictFields,
        });
      } else {
        items.push({
          rowKey: `row_${entry.rowNumber}_${candidate.normalizedMobile}`,
          rowNumber: entry.rowNumber,
          rowStatus: 'existing_same',
          reason: `Already exists with identical details (${existingByMobile.displayMobile})`,
          candidate,
          existingCustomer: existingByMobile,
        });
      }
      continue;
    }

    // Also guard against same Customer ID belonging to a different mobile number
    if (candidate.id && byId.has(candidate.id)) {
      const idOwner = byId.get(candidate.id)!;
      existingCustomersCount++;
      conflictsCount++;
      items.push({
        rowKey: `row_${entry.rowNumber}_${candidate.normalizedMobile}`,
        rowNumber: entry.rowNumber,
        rowStatus: 'conflict',
        reason: `Customer ID ${candidate.id} already belongs to ${idOwner.name} (${idOwner.displayMobile})`,
        candidate,
        existingCustomer: idOwner,
        conflictFields: [`Customer ID collision (different mobile ${idOwner.displayMobile} vs ${candidate.displayMobile})`],
      });
      continue;
    }

    newCustomersCount++;
    items.push({
      rowKey: `row_${entry.rowNumber}_${candidate.normalizedMobile}`,
      rowNumber: entry.rowNumber,
      rowStatus: 'new',
      reason: `New customer (${candidate.displayMobile})`,
      candidate,
    });
  }

  return {
    fileName,
    fileType: parsed.fileType,
    totalRecordsInFile: parsed.records.length,
    newCustomersCount,
    existingCustomersCount,
    duplicateRecordsInFileCount,
    conflictsCount,
    invalidRecordsCount,
    items,
  };
}

export async function executeCustomerImport(
  preview: CustomerImportPreview,
  conflictResolutions: Record<string, CustomerImportConflictResolution> = {}
): Promise<CustomerImportResult> {
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let errors = 0;
  const errorDetails: Array<{ rowNumber: number; reason: string }> = [];

  for (const item of preview.items) {
    if (item.rowStatus === 'invalid') {
      errors++;
      errorDetails.push({ rowNumber: item.rowNumber, reason: item.reason });
      continue;
    }

    if (item.rowStatus === 'in_file_duplicate' || item.rowStatus === 'existing_same') {
      skipped++;
      continue;
    }

    if (item.rowStatus === 'new' && item.candidate) {
      try {
        await registerCustomer(
          {
            id: item.candidate.id,
            name: item.candidate.name,
            mobile: item.candidate.normalizedMobile,
            status: item.candidate.status,
            registrationDate: item.candidate.registrationDate,
            registrationSource: item.candidate.registrationSource || 'imported',
            whatsappConsent: item.candidate.whatsappConsent,
            consentDate: item.candidate.consentDate,
            consentSource: item.candidate.consentSource || 'imported',
            whatsappChannelStatus: item.candidate.whatsappChannelStatus,
            whatsappGroupStatus: item.candidate.whatsappGroupStatus,
            notes: item.candidate.notes,
          },
          {
            emitEvent: false,
            activityAction: 'imported',
            activitySummary: `Imported customer from ${preview.fileName} (Original reg date preserved).`,
          }
        );
        added++;
      } catch (err: any) {
        errors++;
        errorDetails.push({
          rowNumber: item.rowNumber,
          reason: err?.message || 'Failed to add customer record.',
        });
      }
      continue;
    }

    if (item.rowStatus === 'conflict' && item.candidate && item.existingCustomer) {
      const resolution = conflictResolutions[item.rowKey] || 'skip';
      if (resolution !== 'update_existing') {
        skipped++;
        continue;
      }

      // Guard: never merge two DIFFERENT mobile numbers together even if they shared an imported ID
      if (item.candidate.normalizedMobile !== item.existingCustomer.normalizedMobile) {
        try {
          await registerCustomer(
            {
              // Assign a fresh ID because candidate.id collided with another customer
              name: item.candidate.name,
              mobile: item.candidate.normalizedMobile,
              status: item.candidate.status,
              registrationDate: item.candidate.registrationDate,
              registrationSource: item.candidate.registrationSource || 'imported',
              whatsappConsent: item.candidate.whatsappConsent,
              consentDate: item.candidate.consentDate,
              consentSource: item.candidate.consentSource || 'imported',
              whatsappChannelStatus: item.candidate.whatsappChannelStatus,
              whatsappGroupStatus: item.candidate.whatsappGroupStatus,
              notes: item.candidate.notes,
            },
            {
              emitEvent: false,
              activityAction: 'imported',
              activitySummary: `Imported from ${preview.fileName} with new unique Customer ID (original mobile kept separate).`,
            }
          );
          added++;
        } catch (err: any) {
          errors++;
          errorDetails.push({
            rowNumber: item.rowNumber,
            reason: err?.message || 'Failed adding customer on ID conflict.',
          });
        }
        continue;
      }

      // Authorized selective update on matching mobile: strictly preserves original id and registrationDate
      try {
        await updateCustomerAuthorized(
          item.existingCustomer.id,
          {
            name: item.candidate.name,
            status: item.candidate.status,
            whatsappConsent: item.candidate.whatsappConsent,
            consentSource: item.candidate.consentSource || 'imported',
            whatsappChannelStatus: item.candidate.whatsappChannelStatus,
            whatsappGroupStatus: item.candidate.whatsappGroupStatus,
            notes: item.candidate.notes,
          },
          {
            authorized: true,
            reason: `Imported review (${preview.fileName})`,
            activityAction: 'imported',
            emitEvent: false,
          }
        );
        updated++;
      } catch (err: any) {
        errors++;
        errorDetails.push({
          rowNumber: item.rowNumber,
          reason: err?.message || 'Failed updating conflicting customer.',
        });
      }
    }
  }

  emitCustomersChanged();
  return { added, updated, skipped, errors, errorDetails };
}
