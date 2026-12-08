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
  WhatsAppChannelStatus,
  WhatsAppConsentStatus,
  WhatsAppGroupStatus,
} from '../types';
import {
  emitCustomersChanged,
  getAllCustomers,
  normalizeCustomerMobile,
  registerCustomer,
  updateCustomerAuthorized,
} from './customerStorage';
import { isAndroidNative } from './platform';

export const CUSTOMER_EXPORT_FORMAT_ID = 'id-studio-customers-export';
export const CUSTOMER_EXPORT_FORMAT_VERSION = 1;

export interface CustomerJsonExportPayload {
  format: typeof CUSTOMER_EXPORT_FORMAT_ID;
  formatVersion: typeof CUSTOMER_EXPORT_FORMAT_VERSION;
  app: 'ID STUDIO Customer IQ';
  exportedAt: string;
  totalCustomers: number;
  customers: CustomerRecord[];
}

export interface CustomerExportDeliveryResult {
  fileName: string;
  totalExported: number;
  deliveryMethod: 'browser-download' | 'android-documents-share' | 'android-documents';
  message: string;
}

function formatDateTag(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}-${min}`;
}

export function buildCustomerExportJson(customers: CustomerRecord[]): string {
  const sorted = [...customers].sort(
    (a, b) =>
      new Date(a.registrationDate || a.createdAt).getTime() -
      new Date(b.registrationDate || b.createdAt).getTime()
  );
  const payload: CustomerJsonExportPayload = {
    format: CUSTOMER_EXPORT_FORMAT_ID,
    formatVersion: CUSTOMER_EXPORT_FORMAT_VERSION,
    app: 'ID STUDIO Customer IQ',
    exportedAt: new Date().toISOString(),
    totalCustomers: sorted.length,
    customers: sorted,
  };
  return JSON.stringify(payload, null, 2);
}

export function buildCustomerExportCsv(customers: CustomerRecord[]): string {
  const sorted = [...customers].sort(
    (a, b) =>
      new Date(a.registrationDate || a.createdAt).getTime() -
      new Date(b.registrationDate || b.createdAt).getTime()
  );
  const rows = sorted.map((c) => ({
    customer_id: c.id,
    name: c.name,
    mobile_number: c.displayMobile || c.mobileRaw || c.normalizedMobile,
    normalized_mobile: c.normalizedMobile,
    status: c.status,
    registration_date: c.registrationDate,
    registration_source: c.registrationSource,
    whatsapp_consent: c.whatsappConsent,
    consent_date: c.consentDate || '',
    consent_source: c.consentSource || '',
    whatsapp_channel_status: c.whatsappChannelStatus,
    whatsapp_group_status: c.whatsappGroupStatus,
    notes: c.notes || '',
  }));

  const csvBody = Papa.unparse(rows, {
    columns: [
      'customer_id',
      'name',
      'mobile_number',
      'normalized_mobile',
      'status',
      'registration_date',
      'registration_source',
      'whatsapp_consent',
      'consent_date',
      'consent_source',
      'whatsapp_channel_status',
      'whatsapp_group_status',
      'notes',
    ],
  });
  return '\uFEFF' + csvBody;
}

function stringToBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function exportCustomersFile(
  format: 'json' | 'csv',
  customers?: CustomerRecord[]
): Promise<CustomerExportDeliveryResult> {
  const list = customers ?? (await getAllCustomers());
  const dateTag = formatDateTag();
  const fileName =
    format === 'json'
      ? `ID_STUDIO_Customers_${dateTag}.json`
      : `ID_STUDIO_Customers_${dateTag}.csv`;
  const content =
    format === 'json' ? buildCustomerExportJson(list) : buildCustomerExportCsv(list);
  const mimeType =
    format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';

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
        text: `BSM Connect IQ Export (${list.length} customers)`,
        url: cacheWrite.uri,
        dialogTitle: `Share ${format.toUpperCase()} Customer Export`,
      });
      return {
        fileName,
        totalExported: list.length,
        deliveryMethod: 'android-documents-share',
        message: savedToDocuments
          ? `Exported ${list.length} customers to Documents/ID_STUDIO_Customers/${fileName} and opened share sheet.`
          : `Exported ${list.length} customers (${fileName}) via Android share sheet.`,
      };
    } catch (shareErr) {
      if (savedToDocuments) {
        return {
          fileName,
          totalExported: list.length,
          deliveryMethod: 'android-documents',
          message: `Exported ${list.length} customers to Documents/ID_STUDIO_Customers/${fileName}.`,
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
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return {
    fileName,
    totalExported: list.length,
    deliveryMethod: 'browser-download',
    message: `Downloaded ${fileName} (${list.length} customer records).`,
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
