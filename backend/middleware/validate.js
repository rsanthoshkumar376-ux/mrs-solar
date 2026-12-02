import multer from 'multer';
import { ZodError } from 'zod';
import { createFileMetadataSchema, FILE_UPLOAD_PRESETS } from '../schemas/common.js';

/**
 * Formats ZodError issues into concise, user-friendly field validation entries
 * suitable for both MRS SOLAR UI forms and API consumers.
 */
export function formatZodError(zodError) {
  const issues = Array.isArray(zodError?.issues) ? zodError.issues : [];
  const formatted = issues.map((issue) => {
    const field = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : 'body';
    return {
      field,
      message: issue.message || `Invalid value for "${field}"`,
      code: issue.code || 'invalid_type'
    };
  });

  const primaryMessage =
    formatted.length > 0
      ? formatted[0].message
      : 'Validation failed. Please review your input fields.';

  return {
    message: primaryMessage,
    code: 'VALIDATION_ERROR',
    errors: formatted
  };
}

/**
 * Validates `req.body` against a Zod schema as the final backend source of validation truth.
 * Assigns parsed/normalized data back to `req.body` and `req.validatedBody` on success.
 */
export function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      return res.status(400).json(formatZodError(result.error));
    }
    req.validatedBody = result.data;
    req.body = result.data;
    return next();
  };
}

/**
 * Validates `req.query` against a Zod schema.
 */
export function validateQuery(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.query ?? {});
    if (!result.success) {
      return res.status(400).json(formatZodError(result.error));
    }
    req.validatedQuery = result.data;
    return next();
  };
}

/**
 * Validates `req.params` against a Zod schema.
 */
export function validateParams(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.params ?? {});
    if (!result.success) {
      return res.status(400).json(formatZodError(result.error));
    }
    req.validatedParams = result.data;
    return next();
  };
}

/**
 * Extracts all Multer uploaded files from `req.file` or `req.files` cleanly.
 */
function collectUploadedFiles(req) {
  const list = [];
  if (req.file) {
    list.push({ field: req.file.fieldname || 'file', file: req.file });
  }
  if (Array.isArray(req.files)) {
    for (const f of req.files) {
      if (f) list.push({ field: f.fieldname || 'file', file: f });
    }
  } else if (req.files && typeof req.files === 'object') {
    for (const [field, entries] of Object.entries(req.files)) {
      if (Array.isArray(entries)) {
        for (const f of entries) {
          if (f) list.push({ field, file: f });
        }
      }
    }
  }
  return list;
}

/**
 * Express middleware validating Multer file metadata (`originalname`, `mimetype`, `size`)
 * using Zod file metadata schemas. Runs right after Multer parses multipart payloads.
 */
export function validateUploadedFiles({
  preset = 'kycDocument',
  required = false,
  requiredMessage = 'Please upload a valid file.',
  allowBase64Fallback = false,
  customSchema = null
} = {}) {
  const presetConfig = FILE_UPLOAD_PRESETS[preset] || FILE_UPLOAD_PRESETS.kycDocument;
  const schema = customSchema || createFileMetadataSchema(presetConfig);

  return (req, res, next) => {
    const files = collectUploadedFiles(req);

    if (files.length === 0) {
      if (required && !(allowBase64Fallback && req.body?.imageBase64)) {
        return res.status(400).json({
          message: requiredMessage,
          code: 'VALIDATION_ERROR',
          errors: [
            {
              field: 'file',
              message: requiredMessage,
              code: 'custom'
            }
          ]
        });
      }
      return next();
    }

    const errors = [];
    for (const { field, file } of files) {
      const parsed = schema.safeParse({
        originalname: file.originalname,
        mimetype: file.mimetype,
        size: file.size
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          errors.push({
            field: field || (issue.path?.[0] || 'file'),
            message: issue.message,
            code: issue.code || 'invalid_type'
          });
        }
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        message: errors[0].message,
        code: 'VALIDATION_ERROR',
        errors
      });
    }

    return next();
  };
}

/**
 * Translates Multer upload limits and Zod errors into structured HTTP 400 responses
 * instead of falling through as generic 500 Internal Server Errors.
 */
export function handleMulterAndValidationErrors(err, req, res, next) {
  if (!err) return next();

  if (err instanceof ZodError) {
    return res.status(400).json(formatZodError(err));
  }

  if (err instanceof multer.MulterError || err?.name === 'MulterError') {
    let message = 'File upload failed validation.';
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = 'Uploaded file is too large. Please upload a smaller file within the permitted size limit.';
    } else if (err.code === 'LIMIT_FILE_COUNT') {
      message = 'Too many files uploaded in a single request.';
    } else if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      message = `Unexpected upload field "${err.field || 'file'}". Please use a supported attachment slot.`;
    } else if (err.message) {
      message = err.message;
    }

    return res.status(400).json({
      message,
      code: 'VALIDATION_ERROR',
      errors: [
        {
          field: err.field || 'file',
          message,
          code: err.code || 'upload_error'
        }
      ]
    });
  }

  return next(err);
}
