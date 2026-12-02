import path from 'path';
import { z } from 'zod';

/**
 * Strips empty strings, nulls, and whitespace-only values to `undefined`.
 */
export function emptyToUndefined(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

/**
 * Normalizes Indian mobile numbers to a compact 10-digit string.
 */
export function normalizeIndianMobile(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/[\s\-().]/g, '')
    .replace(/^\+?91/, '')
    .replace(/^0+/, '');
}

/**
 * Zod v4 helper for custom enum validation errors.
 */
export function enumField(values, message) {
  return z.enum(values, { error: () => message });
}

/**
 * Required trimmed non-empty string with single clean error per violation.
 */
export function reqStr(label, { min = 1, max = 300 } = {}) {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const trimmed = String(v).trim();
      return trimmed === '' ? undefined : trimmed;
    },
    z
      .string({
        error: (iss) => (iss.input === undefined ? `${label} is required` : `${label} must be text`)
      })
      .min(min, min === 1 ? `${label} is required` : `${label} must be at least ${min} characters`)
      .max(max, `${label} must be at most ${max} characters`)
  );
}

/**
 * Optional trimmed string allowing `""` cleanly on create/edit forms.
 */
export function optStr(label = 'Field', { max = 1000 } = {}) {
  return z.preprocess(
    (v) => {
      if (v === undefined) return undefined;
      if (v === null) return '';
      return String(v).trim();
    },
    z
      .string({ error: () => `${label} must be text` })
      .max(max, `${label} must be at most ${max} characters`)
      .optional()
  );
}

/**
 * Required finite numeric field (parses numeric strings from FormData safely).
 */
export function reqNum(label, { min = -Infinity, max = Infinity, int = false, gt = undefined } = {}) {
  return z.preprocess(
    (v) => {
      if (v === '' || v === null || v === undefined) return undefined;
      if (typeof v === 'boolean') return NaN;
      return typeof v === 'string' ? Number(v.trim()) : Number(v);
    },
    z
      .number({
        error: (iss) => (iss.input === undefined ? `${label} is required` : `${label} must be a valid number`)
      })
      .refine((n) => Number.isFinite(n), { message: `${label} must be a valid number` })
      .refine((n) => (!int ? true : Number.isInteger(n)), { message: `${label} must be a whole number` })
      .refine((n) => (gt === undefined ? true : n > gt), { message: `${label} must be greater than ${gt}` })
      .refine((n) => (Number.isFinite(min) ? n >= min : true), {
        message: `${label} must be at least ${min}`
      })
      .refine((n) => (Number.isFinite(max) ? n <= max : true), {
        message: `${label} must be at most ${max}`
      })
  );
}

/**
 * Optional finite numeric field. Empty/undefined returns `undefined`; `0` is preserved.
 */
export function optNum(label, { min = -Infinity, max = Infinity, int = false, gt = undefined, nullable = false } = {}) {
  const numSchema = z
    .number({ error: () => `${label} must be a valid number` })
    .refine((n) => Number.isFinite(n), { message: `${label} must be a valid number` })
    .refine((n) => (!int ? true : Number.isInteger(n)), { message: `${label} must be a whole number` })
    .refine((n) => (gt === undefined ? true : n > gt), { message: `${label} must be greater than ${gt}` })
    .refine((n) => (Number.isFinite(min) ? n >= min : true), {
      message: `${label} must be at least ${min}`
    })
    .refine((n) => (Number.isFinite(max) ? n <= max : true), {
      message: `${label} must be at most ${max}`
    });

  return z.preprocess((v) => {
    if (v === '' || v === undefined) return undefined;
    if (v === null) return nullable ? null : undefined;
    if (typeof v === 'boolean') return NaN;
    return typeof v === 'string' ? Number(v.trim()) : Number(v);
  }, nullable ? numSchema.nullable().optional() : numSchema.optional());
}

/**
 * Boolean coercion supporting `'true'`, `'false'`, `'1'`, `'0'`, `true`, `false`.
 */
export function optBool(defaultVal = undefined) {
  return z.preprocess((v) => {
    if (v === undefined || v === null || v === '') return defaultVal;
    if (typeof v === 'boolean') return v;
    const s = String(v).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
    return v;
  }, z.boolean({ error: () => 'Value must be true or false' }).optional());
}

/**
 * Required Indian 10-digit mobile number schema (`^[6-9]\d{9}$`).
 */
export function reqIndianMobile(label = 'Mobile number') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const normalized = normalizeIndianMobile(v);
      return normalized === '' ? undefined : normalized;
    },
    z
      .string({
        error: (iss) => (iss.input === undefined ? `${label} is required` : `${label} must be a valid 10-digit Indian mobile number`)
      })
      .regex(/^[6-9]\d{9}$/, `${label} must be a valid 10-digit Indian mobile number`)
  );
}

/**
 * Optional Indian mobile number (`""` allowed for clearing/omitting).
 */
export function optIndianMobile(label = 'Alternate mobile number') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const trimmed = String(v).trim();
      if (trimmed === '') return '';
      return normalizeIndianMobile(trimmed);
    },
    z
      .union([
        z.literal(''),
        z.string().regex(/^[6-9]\d{9}$/, `${label} must be a valid 10-digit Indian mobile number`)
      ])
      .optional()
  );
}

/**
 * Required lowercase trimmed email address.
 */
export function reqEmail(label = 'Email address') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const trimmed = String(v).trim().toLowerCase();
      return trimmed === '' ? undefined : trimmed;
    },
    z
      .string({
        error: (iss) => (iss.input === undefined ? `${label} is required` : `${label} must be a valid email address`)
      })
      .max(254, `${label} is too long`)
      .email(`${label} must be a valid email address (e.g. name@example.com)`)
  );
}

/**
 * Optional lowercase email (`""` allowed on forms).
 */
export function optEmail(label = 'Email address') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const trimmed = String(v).trim().toLowerCase();
      return trimmed === '' ? '' : trimmed;
    },
    z
      .union([
        z.literal(''),
        z
          .string()
          .max(254, `${label} is too long`)
          .email(`${label} must be a valid email address (e.g. name@example.com)`)
      ])
      .optional()
  );
}

/**
 * Strict calendar date validator supporting YYYY-MM-DD and valid ISO 8601 strings.
 */
export function isValidCalendarDateString(raw) {
  const s = String(raw || '').trim();
  if (!s) return false;
  const ymdMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
      return false;
    }
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month - 1 &&
      dt.getUTCDate() === day
    );
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts);
}

export function reqIsoDate(label = 'Date') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const s = String(v).trim();
      return s === '' ? undefined : s;
    },
    z
      .string({
        error: (iss) => (iss.input === undefined ? `${label} is required` : `${label} must be a valid calendar date`)
      })
      .refine(isValidCalendarDateString, {
        message: `${label} must be a valid calendar date (YYYY-MM-DD)`
      })
  );
}

export function optIsoDate(label = 'Date') {
  return z.preprocess(
    (v) => {
      if (v === undefined || v === null) return undefined;
      const s = String(v).trim();
      return s === '' ? '' : s;
    },
    z
      .union([
        z.literal(''),
        z.string().refine(isValidCalendarDateString, {
          message: `${label} must be a valid calendar date (YYYY-MM-DD)`
        })
      ])
      .optional()
  );
}

function isValidAadhaarInput(val) {
  const compact = String(val || '').replace(/[\s-]/g, '');
  return (
    /^\d{12}$/.test(compact) ||
    /^X{4,8}\d{4}$/i.test(compact) ||
    /^\*{4,8}\d{4}$/.test(compact) ||
    /^\d{4}$/.test(compact)
  );
}

export const aadhaarReqSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? undefined : s;
  },
  z
    .string({
      error: (iss) => (iss.input === undefined ? 'Aadhaar number is required' : 'Aadhaar number is required')
    })
    .refine(isValidAadhaarInput, {
      message: 'Aadhaar number must be 12 digits (or masked XXXX-XXXX-1234)'
    })
);

export const aadhaarOptSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? '' : s;
  },
  z
    .union([
      z.literal(''),
      z.string().refine(isValidAadhaarInput, {
        message: 'Aadhaar number must be 12 digits (or masked XXXX-XXXX-1234)'
      })
    ])
    .optional()
);

export const panOptSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim().toUpperCase();
    return s === '' ? '' : s;
  },
  z
    .union([
      z.literal(''),
      z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'PAN number must follow valid 10-character format (e.g. ABCDE1234F)')
    ])
    .optional()
);

export const ifscOptSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim().toUpperCase();
    return s === '' ? '' : s;
  },
  z
    .union([
      z.literal(''),
      z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC code must be 11 characters (e.g. SBIN0001234)')
    ])
    .optional()
);

export const pinCodeOptSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? '' : s;
  },
  z
    .union([
      z.literal(''),
      z.string().regex(/^[1-9][0-9]{5}$/, 'PIN code must be a valid 6-digit Indian postal code')
    ])
    .optional()
);

export const utrReqSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? undefined : s;
  },
  z
    .string({
      error: (iss) =>
        iss.input === undefined
          ? 'UTR / transaction reference number is required'
          : 'UTR / transaction reference number is required'
    })
    .regex(/^[A-Za-z0-9]{8,30}$/, 'UTR reference must be 8 to 30 alphanumeric characters (e.g. 12-digit UPI UTR)')
);

export const utrOptSchema = z.preprocess(
  (v) => {
    if (v === undefined || v === null) return undefined;
    const s = String(v).trim();
    return s === '' ? '' : s;
  },
  z
    .union([
      z.literal(''),
      z.string().regex(/^[A-Za-z0-9]{8,30}$/, 'UTR reference must be 8 to 30 alphanumeric characters (e.g. 12-digit UPI UTR)')
    ])
    .optional()
);

export const latitudeOptSchema = optNum('Latitude', { min: -90, max: 90, nullable: true });
export const longitudeOptSchema = optNum('Longitude', { min: -180, max: 180, nullable: true });

export const BLOCKED_DANGEROUS_EXTENSIONS = new Set([
  '.exe', '.dll', '.bat', '.cmd', '.sh', '.ps1', '.vbs', '.js', '.mjs', '.cjs',
  '.php', '.jsp', '.asp', '.aspx', '.cgi', '.pl', '.py', '.rb', '.html', '.htm'
]);

export const FILE_UPLOAD_PRESETS = {
  kycDocument: {
    label: 'KYC / agreement document',
    maxSizeBytes: 15 * 1024 * 1024,
    allowedMimeTypes: [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'application/pdf'
    ],
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.pdf']
  },
  visionImage: {
    label: 'Solar inspection image',
    maxSizeBytes: 10 * 1024 * 1024,
    allowedMimeTypes: [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
      'application/pdf'
    ],
    allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.pdf']
  },
  csvStatement: {
    label: 'Bank statement CSV file',
    maxSizeBytes: 10 * 1024 * 1024,
    allowedMimeTypes: [
      'text/csv',
      'application/csv',
      'text/plain',
      'application/vnd.ms-excel',
      'application/octet-stream'
    ],
    allowedExtensions: ['.csv']
  },
  jsonBackup: {
    label: 'Database backup JSON file',
    maxSizeBytes: 15 * 1024 * 1024,
    allowedMimeTypes: [
      'application/json',
      'text/json',
      'text/plain',
      'application/octet-stream'
    ],
    allowedExtensions: ['.json']
  }
};

/**
 * Creates a reusable Zod schema for uploaded Multer file metadata (`originalname`, `mimetype`, `size`).
 */
export function createFileMetadataSchema({
  label = 'Uploaded file',
  maxSizeBytes = 15 * 1024 * 1024,
  allowedMimeTypes = [],
  allowedExtensions = []
} = {}) {
  const maxMb = Math.round((maxSizeBytes / (1024 * 1024)) * 10) / 10;
  const normalizedMimes = new Set(allowedMimeTypes.map((m) => String(m).toLowerCase()));
  const normalizedExts = new Set(allowedExtensions.map((e) => String(e).toLowerCase()));

  return z
    .object({
      originalname: z
        .string({ error: () => `${label} filename is required` })
        .min(1, `${label} filename cannot be empty`)
        .max(255, `${label} filename must be at most 255 characters`)
        .refine((name) => !name.includes('\0') && !name.includes('..') && !/[\\/]/.test(name), {
          message: `${label} filename contains unsafe path characters`
        }),
      mimetype: z
        .string({ error: () => `${label} MIME type is required` })
        .min(3, `${label} MIME type is invalid`)
        .max(120, `${label} MIME type is too long`),
      size: z
        .number({ error: () => `${label} size must be a valid number` })
        .int(`${label} size must be an integer in bytes`)
        .positive(`${label} cannot be empty (0 bytes)`)
        .max(maxSizeBytes, `${label} exceeds the maximum allowed size of ${maxMb} MB`)
    })
    .passthrough()
    .superRefine((file, ctx) => {
      const ext = path.extname(String(file.originalname || '')).toLowerCase();
      const mime = String(file.mimetype || '').toLowerCase().split(';')[0].trim();

      if (ext && BLOCKED_DANGEROUS_EXTENSIONS.has(ext)) {
        ctx.addIssue({
          code: 'custom',
          path: ['originalname'],
          message: `${label} file extension "${ext}" is blocked for security reasons`
        });
        return;
      }

      if (normalizedExts.size > 0 && (!ext || !normalizedExts.has(ext))) {
        ctx.addIssue({
          code: 'custom',
          path: ['originalname'],
          message: `${label} must use an allowed extension: ${Array.from(normalizedExts).join(', ')}`
        });
      }

      if (normalizedMimes.size > 0 && !normalizedMimes.has(mime)) {
        ctx.addIssue({
          code: 'custom',
          path: ['mimetype'],
          message: `${label} MIME type "${mime}" is not permitted`
        });
      }
    });
}
