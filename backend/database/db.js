import mongoose from 'mongoose';
import mysql from 'mysql2/promise';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '..', '.env') });
dotenv.config();

// Ensure reliable DNS resolution for cloud SRV/host queries
try {
  dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
} catch (e) {
  console.warn('Could not set custom DNS servers:', e.message);
}

const DATA_DIR = path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');


// ─── Ensure Local Data Dirs ──────────────────────────────────────────────────
async function ensureDirs() {
  const baseDir = process.env.VERCEL ? '/tmp' : DATA_DIR;
  try {
    await fs.mkdir(baseDir, { recursive: true });
    await fs.mkdir(path.join(baseDir, 'backups'), { recursive: true });
    await fs.mkdir(path.join(baseDir, 'uploads'), { recursive: true });
  } catch (e) {}
}

// Write queue for local JSON file fallback
const writeQueues = {};

function matchQuery(item, query) {
  if (!item) return false;
  for (const key in query) {
    if (query[key] && typeof query[key] === 'object' && !Array.isArray(query[key])) {
      if (JSON.stringify(item[key]) !== JSON.stringify(query[key])) return false;
    } else {
      if (item[key] !== query[key]) return false;
    }
  }
  return true;
}

function generateId(collection) {
  const prefix = collection.substring(0, 3).toUpperCase();
  const timestamp = Date.now().toString().slice(-6);
  const random = Math.floor(100 + Math.random() * 900);
  return `${prefix}-${timestamp}-${random}`;
}

// ─── Local JSON Database Engine (Fallback) ──────────────────────────────────
class JsonDatabaseEngine {
  getFilePath(collection) {
    const baseDir = process.env.VERCEL ? '/tmp' : DATA_DIR;
    return path.join(baseDir, `${collection}.json`);
  }

  async readCollection(collection) {
    await ensureDirs();
    const filePath = this.getFilePath(collection);
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      return JSON.parse(data);
    } catch (error) {
      if (process.env.VERCEL && error.code === 'ENOENT') {
        try {
          const originalData = await fs.readFile(path.join(DATA_DIR, `${collection}.json`), 'utf-8');
          return JSON.parse(originalData);
        } catch {}
      }
      if (error.code === 'ENOENT') return [];
      console.error(`Error reading collection ${collection}:`, error);
      return [];
    }
  }

  async writeCollection(collection, data) {
    await ensureDirs();
    const filePath = this.getFilePath(collection);
    
    if (!writeQueues[collection]) {
      writeQueues[collection] = Promise.resolve();
    }

    const writePromise = writeQueues[collection].then(async () => {
      const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
      const payload = JSON.stringify(data, null, 2);
      try {
        await fs.writeFile(tempPath, payload, 'utf-8');
        try {
          await fs.rename(tempPath, filePath);
        } catch (renameErr) {
          if (renameErr.code === 'EPERM' || renameErr.code === 'EACCES') {
            await fs.writeFile(filePath, payload, 'utf-8');
            try { await fs.unlink(tempPath); } catch {}
          } else {
            throw renameErr;
          }
        }
      } catch (err) {
        console.error(`Error writing collection ${collection}:`, err);
        try { await fs.unlink(tempPath); } catch {}
      }
    });

    writeQueues[collection] = writePromise.catch(() => {});
    return writePromise;
  }

  async find(collection, query = {}) {
    const data = await this.readCollection(collection);
    return data.filter(item => matchQuery(item, query));
  }

  async findOne(collection, query = {}) {
    const data = await this.readCollection(collection);
    return data.find(item => matchQuery(item, query)) || null;
  }

  async create(collection, record) {
    const data = await this.readCollection(collection);
    const newRecord = {
      _id: record._id || generateId(collection),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...record
    };
    data.push(newRecord);
    await this.writeCollection(collection, data);
    return newRecord;
  }

  async updateOne(collection, query, updateData) {
    const data = await this.readCollection(collection);
    const index = data.findIndex(item => matchQuery(item, query));
    if (index === -1) return null;

    const cleanUpdate = { ...updateData };
    delete cleanUpdate._id;
    delete cleanUpdate.createdAt;

    data[index] = {
      ...data[index],
      ...cleanUpdate,
      updatedAt: new Date().toISOString()
    };

    await this.writeCollection(collection, data);
    return data[index];
  }

  async updateMany(collection, query, updateData) {
    const data = await this.readCollection(collection);
    let count = 0;
    
    const cleanUpdate = { ...updateData };
    delete cleanUpdate._id;
    delete cleanUpdate.createdAt;

    const updatedData = data.map(item => {
      if (matchQuery(item, query)) {
        count++;
        return {
          ...item,
          ...cleanUpdate,
          updatedAt: new Date().toISOString()
        };
      }
      return item;
    });

    if (count > 0) {
      await this.writeCollection(collection, updatedData);
    }
    return { modifiedCount: count };
  }

  async deleteOne(collection, query) {
    const data = await this.readCollection(collection);
    const index = data.findIndex(item => matchQuery(item, query));
    if (index === -1) return { deletedCount: 0 };

    data.splice(index, 1);
    await this.writeCollection(collection, data);
    return { deletedCount: 1 };
  }

  async deleteMany(collection, query = {}) {
    const data = await this.readCollection(collection);
    const initialLen = data.length;
    const remaining = data.filter(item => !matchQuery(item, query));
    const deletedCount = initialLen - remaining.length;
    await this.writeCollection(collection, remaining);
    return { deletedCount };
  }
}

const jsonDb = new JsonDatabaseEngine();

// ─── MySQL Engine ───────────────────────────────────────────────────────────
let mysqlPool = null;

// In-Memory Micro-Cache for low-latency queries (reduces overseas database round-trips)
const queryCache = new Map();
const CACHE_TTL_MS = 10000; // 10 seconds TTL

export function invalidateCache(collection) {
  if (collection) {
    queryCache.delete(collection);
  } else {
    queryCache.clear();
  }
}

function isMySQLConnected() {
  return mysqlPool !== null;
}

let tablesInitialized = false;

async function initMySQLTables() {
  if (!mysqlPool || tablesInitialized) return;
  const collections = [
    'users', 'customers', 'payments', 'audit_logs', 'notifications', 
    'settings', 'customer_documents', 'audit_runs', 'leads', 'tickets',
    'employees', 'departments', 'teams', 'tasks', 'targets', 
    'attendance', 'leave_requests', 'solar_projects',
    'ai_conversations', 'ai_messages', 'ai_analyses', 'ai_reviews', 'ai_image_analyses', 'ai_analysis_reports', 'ai_usage_logs',
    'password_change_logs',
    'support_tickets', 'support_messages', 'support_assignments', 'support_notifications', 'support_status_history',
    'account_invitations', 'customer_assignments', 'account_activity_logs', 'password_reset_tokens', 'email_notifications',
    'referrals', 'solar_cloud_records', 'solar_cloud_reports',
    'visit_locations', 'geocoded_addresses', 'inventory',
    'employee_monthly_targets', 'installation_verifications', 'monthly_performance',
    'salary_structures', 'payroll_records', 'payroll_adjustments', 'payroll_approvals',
    'employee_upi_details', 'payout_transactions', 'payout_webhook_logs', 'payroll_batches',
    'worker_applications', 'worker_application_otps', 'loan_applications'
  ];
  
  try {
    // Run table creation in parallel for 10x faster startup / cold-start
    await Promise.all(collections.map(col =>
      mysqlPool.query(`
        CREATE TABLE IF NOT EXISTS mrs_${col} (
          id VARCHAR(120) PRIMARY KEY,
          data JSON NOT NULL,
          updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `).catch(e => console.warn(`Could not init table mrs_${col}:`, e.message))
    ));
    tablesInitialized = true;
  } catch (e) {
    console.warn('initMySQLTables batch error:', e.message);
  }
}

class MySQLDatabaseEngine {
  async ensureTable(collection) {
    if (!mysqlPool) return;
    try {
      await mysqlPool.query(`
        CREATE TABLE IF NOT EXISTS mrs_${collection} (
          id VARCHAR(120) PRIMARY KEY,
          data JSON NOT NULL,
          updatedAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
      `);
    } catch (e) {
      console.warn(`Could not ensure table mrs_${collection}:`, e.message);
    }
  }

  async find(collection, query = {}) {
    try {
      let allItems;
      const cached = queryCache.get(collection);
      if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
        allItems = cached.items;
      } else {
        const [rows] = await mysqlPool.query(`SELECT data FROM mrs_${collection}`);
        allItems = rows.map(r => typeof r.data === 'string' ? JSON.parse(r.data) : r.data);
        queryCache.set(collection, { items: allItems, timestamp: Date.now() });
      }
      return allItems.filter(item => matchQuery(item, query));
    } catch (err) {
      if (err.message && err.message.includes("doesn't exist")) {
        await this.ensureTable(collection);
        return [];
      }
      console.error(`MySQL find error on ${collection}:`, err.message);
      return jsonDb.find(collection, query);
    }
  }

  async findOne(collection, query = {}) {
    // 1. Instant cache match (0ms latency)
    const cached = queryCache.get(collection);
    if (cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
      const match = cached.items.find(item => matchQuery(item, query));
      if (match) return match;
    }

    // 2. Direct primary key index lookup if querying by _id
    if (query._id && Object.keys(query).length === 1 && mysqlPool) {
      try {
        const [rows] = await mysqlPool.query(`SELECT data FROM mrs_${collection} WHERE id = ? LIMIT 1`, [query._id]);
        if (rows.length > 0) {
          const r = rows[0];
          return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        }
        return null;
      } catch (err) {
        // Fall back to general find
      }
    }

    const items = await this.find(collection, query);
    return items.length > 0 ? items[0] : null;
  }

  async create(collection, record) {
    invalidateCache(collection);
    const id = record._id || generateId(collection);
    const newRecord = {
      _id: id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...record
    };
    try {
      await mysqlPool.query(
        `INSERT INTO mrs_${collection} (id, data) VALUES (?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)`,
        [id, JSON.stringify(newRecord)]
      );
      await jsonDb.create(collection, newRecord).catch(() => {});
      return newRecord;
    } catch (err) {
      if (err.message && err.message.includes("doesn't exist")) {
        await this.ensureTable(collection);
        try {
          await mysqlPool.query(
            `INSERT INTO mrs_${collection} (id, data) VALUES (?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)`,
            [id, JSON.stringify(newRecord)]
          );
          await jsonDb.create(collection, newRecord).catch(() => {});
          return newRecord;
        } catch (retryErr) {
          console.error(`MySQL create retry error on ${collection}:`, retryErr.message);
        }
      }
      console.error(`MySQL create error on ${collection}:`, err.message);
      return jsonDb.create(collection, newRecord);
    }
  }

  async updateOne(collection, query, updateData) {
    invalidateCache(collection);
    try {
      const existing = await this.findOne(collection, query);
      if (!existing) return null;

      const cleanUpdate = { ...updateData };
      delete cleanUpdate._id;
      delete cleanUpdate.createdAt;

      const updated = {
        ...existing,
        ...cleanUpdate,
        updatedAt: new Date().toISOString()
      };

      await mysqlPool.query(
        `UPDATE mrs_${collection} SET data = ? WHERE id = ?`,
        [JSON.stringify(updated), existing._id]
      );
      await jsonDb.updateOne(collection, query, updateData).catch(() => {});
      invalidateCache(collection);
      return updated;
    } catch (err) {
      console.error(`MySQL updateOne error on ${collection}:`, err.message);
      return jsonDb.updateOne(collection, query, updateData);
    }
  }

  async updateMany(collection, query, updateData) {
    invalidateCache(collection);
    const items = await this.find(collection, query);
    let count = 0;
    for (const item of items) {
      await this.updateOne(collection, { _id: item._id }, updateData);
      count++;
    }
    return { modifiedCount: count };
  }

  async deleteOne(collection, query) {
    invalidateCache(collection);
    try {
      const existing = await this.findOne(collection, query);
      if (!existing) return { deletedCount: 0 };

      const [res] = await mysqlPool.query(
        `DELETE FROM mrs_${collection} WHERE id = ?`,
        [existing._id]
      );
      await jsonDb.deleteOne(collection, query).catch(() => {});
      invalidateCache(collection);
      return { deletedCount: res.affectedRows };
    } catch (err) {
      console.error(`MySQL deleteOne error on ${collection}:`, err.message);
      return jsonDb.deleteOne(collection, query);
    }
  }

  async deleteMany(collection, query = {}) {
    invalidateCache(collection);
    try {
      if (Object.keys(query).length === 0) {
        const [res] = await mysqlPool.query(`DELETE FROM mrs_${collection}`);
        await jsonDb.deleteMany(collection, query).catch(() => {});
        return { deletedCount: res.affectedRows };
      }
      const items = await this.find(collection, query);
      let count = 0;
      for (const item of items) {
        await this.deleteOne(collection, { _id: item._id });
        count++;
      }
      return { deletedCount: count };
    } catch (err) {
      console.error(`MySQL deleteMany error on ${collection}:`, err.message);
      return jsonDb.deleteMany(collection, query);
    }
  }
}

const mysqlDb = new MySQLDatabaseEngine();

// ─── Mongoose Model Cache ───────────────────────────────────────────────────
function getModel(name) {
  if (mongoose.models[name]) return mongoose.models[name];
  const schema = new mongoose.Schema(
    { _id: { type: String, required: true } },
    { strict: false, timestamps: true, collection: name }
  );

  // High-performance MongoDB Indexes (Zero full-table scans)
  if (name === 'customers') {
    schema.index({ customerId: 1 }, { unique: true, sparse: true });
    schema.index({ mobileNumber: 1 });
    schema.index({ paymentStatus: 1 });
    schema.index({ 'emiSchedule.dueDate': 1 });
    schema.index({ loanStatus: 1 });
    schema.index({ createdAt: -1 });
  } else if (name === 'payments') {
    schema.index({ customerId: 1 });
    schema.index({ paymentDate: -1 });
    schema.index({ utrNumber: 1 }, { sparse: true });
    schema.index({ status: 1 });
    schema.index({ receiptId: 1 });
  } else if (name === 'notifications') {
    schema.index({ customerId: 1 });
    schema.index({ role: 1 });
    schema.index({ read: 1 });
    schema.index({ createdAt: -1 });
  } else if (name === 'users') {
    schema.index({ username: 1 }, { unique: true, sparse: true });
    schema.index({ customerId: 1 }, { sparse: true });
  } else if (name === 'audit_runs') {
    schema.index({ auditDate: 1 });
    schema.index({ status: 1 });
  }

  return mongoose.model(name, schema);
}

export async function initMongoIndexes() {
  if (!isMongoConnected()) return;
  try {
    const cols = ['customers', 'payments', 'notifications', 'users', 'audit_runs'];
    for (const col of cols) {
      const Model = getModel(col);
      await Model.createIndexes();
    }
    console.log('⚡ MongoDB performance indexes successfully created & verified!');
  } catch (err) {
    console.warn('MongoDB index initialization note:', err.message);
  }
}

function isMongoConnected() {
  return mongoose.connection.readyState === 1;
}

// ─── Multi-Database Unified Adapter ─────────────────────────────────────────
class UnifiedDatabase {
  getEngine() {
    if (isMySQLConnected()) return mysqlDb;
    if (isMongoConnected()) return null; // handled via mongoose
    return jsonDb;
  }

  async find(collection, query = {}) {
    if (isMySQLConnected()) return mysqlDb.find(collection, query);
    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        return await Model.find(query).lean();
      } catch (err) {
        console.error(`MongoDB find error on ${collection}:`, err.message);
      }
    }
    return jsonDb.find(collection, query);
  }

  async findOne(collection, query = {}) {
    if (isMySQLConnected()) return mysqlDb.findOne(collection, query);
    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const doc = await Model.findOne(query).lean();
        return doc || null;
      } catch (err) {
        console.error(`MongoDB findOne error on ${collection}:`, err.message);
      }
    }
    return jsonDb.findOne(collection, query);
  }

  async create(collection, record) {
    if (isMySQLConnected()) return mysqlDb.create(collection, record);
    const id = record._id || generateId(collection);
    const newRecord = { _id: id, ...record };

    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const doc = new Model(newRecord);
        await doc.save();
        await jsonDb.create(collection, newRecord).catch(() => {});
        return doc.toObject({ versionKey: false });
      } catch (err) {
        console.error(`MongoDB create error on ${collection}:`, err.message);
      }
    }
    return jsonDb.create(collection, newRecord);
  }

  async updateOne(collection, query, updateData) {
    if (isMySQLConnected()) return mysqlDb.updateOne(collection, query, updateData);
    const cleanUpdate = { ...updateData };
    delete cleanUpdate.__v;

    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const doc = await Model.findOneAndUpdate(
          query,
          { $set: cleanUpdate },
          { new: true, upsert: false, strict: false }
        ).lean();
        await jsonDb.updateOne(collection, query, updateData).catch(() => {});
        if (doc) return doc;
      } catch (err) {
        console.error(`MongoDB updateOne error on ${collection}:`, err.message);
      }
    }
    return jsonDb.updateOne(collection, query, updateData);
  }

  async updateMany(collection, query, updateData) {
    if (isMySQLConnected()) return mysqlDb.updateMany(collection, query, updateData);
    const cleanUpdate = { ...updateData };
    delete cleanUpdate._id;
    delete cleanUpdate.__v;

    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const result = await Model.updateMany(query, { $set: cleanUpdate }, { strict: false });
        await jsonDb.updateMany(collection, query, updateData).catch(() => {});
        return { modifiedCount: result.modifiedCount };
      } catch (err) {
        console.error(`MongoDB updateMany error on ${collection}:`, err.message);
      }
    }
    return jsonDb.updateMany(collection, query, updateData);
  }

  async deleteOne(collection, query) {
    if (isMySQLConnected()) return mysqlDb.deleteOne(collection, query);
    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const result = await Model.deleteOne(query);
        await jsonDb.deleteOne(collection, query).catch(() => {});
        return { deletedCount: result.deletedCount };
      } catch (err) {
        console.error(`MongoDB deleteOne error on ${collection}:`, err.message);
      }
    }
    return jsonDb.deleteOne(collection, query);
  }

  async deleteMany(collection, query = {}) {
    if (isMySQLConnected()) return mysqlDb.deleteMany(collection, query);
    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const result = await Model.deleteMany(query);
        await jsonDb.deleteMany(collection, query).catch(() => {});
        return { deletedCount: result.deletedCount };
      } catch (err) {
        console.error(`MongoDB deleteMany error on ${collection}:`, err.message);
      }
    }
    return jsonDb.deleteMany(collection, query);
  }

  async countDocuments(collection, query = {}) {
    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        return await Model.countDocuments(query);
      } catch (err) {
        console.error(`MongoDB countDocuments error on ${collection}:`, err.message);
      }
    }
    const items = await this.find(collection, query);
    return items.length;
  }

  async findPaginated(collection, query = {}, options = {}) {
    const page = Math.max(1, parseInt(options.page) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(options.limit) || 10));
    const skip = (page - 1) * limit;
    const sort = options.sort || { createdAt: -1 };

    if (isMongoConnected()) {
      try {
        const Model = getModel(collection);
        const [data, total] = await Promise.all([
          Model.find(query).sort(sort).skip(skip).limit(limit).lean(),
          Model.countDocuments(query)
        ]);
        return {
          data,
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        };
      } catch (err) {
        console.error(`MongoDB findPaginated error on ${collection}:`, err.message);
      }
    }

    const all = await this.find(collection, query);
    const sortKey = Object.keys(sort)[0] || 'createdAt';
    const sortDir = sort[sortKey] === 1 ? 1 : -1;
    all.sort((a, b) => {
      const valA = a[sortKey] ?? '';
      const valB = b[sortKey] ?? '';
      if (valA < valB) return -1 * sortDir;
      if (valA > valB) return 1 * sortDir;
      return 0;
    });

    const total = all.length;
    const data = all.slice(skip, skip + limit);
    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    };
  }

  async backup() {
    await ensureDirs();
    const collections = ['users', 'customers', 'payments', 'audit_logs', 'notifications'];
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupSubdir = path.join(BACKUP_DIR, `backup-${timestamp}`);
    await fs.mkdir(backupSubdir, { recursive: true });

    for (const col of collections) {
      try {
        const data = await this.find(col);
        await fs.writeFile(
          path.join(backupSubdir, `${col}.json`),
          JSON.stringify(data, null, 2),
          'utf-8'
        );
      } catch {
        await fs.writeFile(path.join(backupSubdir, `${col}.json`), '[]', 'utf-8');
      }
    }

    return { backupName: `backup-${timestamp}`, timestamp };
  }

  async listBackups() {
    await ensureDirs();
    try {
      const dirs = await fs.readdir(BACKUP_DIR);
      return dirs.filter(name => name.startsWith('backup-'));
    } catch {
      return [];
    }
  }

  async restore(backupName) {
    const collections = ['users', 'customers', 'payments', 'audit_logs', 'notifications'];
    const backupSubdir = path.join(BACKUP_DIR, backupName);

    for (const col of collections) {
      const backupPath = path.join(backupSubdir, `${col}.json`);
      await fs.access(backupPath);
    }

    for (const col of collections) {
      const backupPath = path.join(backupSubdir, `${col}.json`);
      const raw = await fs.readFile(backupPath, 'utf-8');
      const records = JSON.parse(raw);

      if (col === 'customers' && records.length === 0) {
        // Safety guard: Never wipe live customer records when restoring an empty backup
        continue;
      }

      if (col === 'users') {
        // Preserve current admin user(s) with username MRSassociates so admin login never breaks
        const currentUsers = await this.find('users');
        const mrsAdmin = currentUsers.find(u => u.role === 'admin' && String(u.username).toLowerCase() === 'mrsassociates');
        if (mrsAdmin && !records.some(r => String(r.username).toLowerCase() === 'mrsassociates')) {
          records.push(mrsAdmin);
        }
      }

      if (isMySQLConnected()) {
        await mysqlPool.query(`DELETE FROM mrs_${col}`);
        for (const item of records) {
          const id = item._id || generateId(col);
          await mysqlPool.query(
            `INSERT INTO mrs_${col} (id, data) VALUES (?, ?)`,
            [id, JSON.stringify(item)]
          );
        }
      } else if (isMongoConnected()) {
        const Model = getModel(col);
        await Model.deleteMany({});
        if (records.length > 0) {
          await Model.insertMany(records, { ordered: false, strict: false });
        }
      }
      await jsonDb.writeCollection(col, records);
    }

    return { restored: true };
  }
}

// ─── Connection Manager ─────────────────────────────────────────────────────
export async function connectDB() {
  // 1. Primary: TiDB Cloud MySQL (Permanent Cloud Relational Database)
  try {
    console.log('🔄 Connecting to TiDB Cloud MySQL Database...');
    const host = process.env.MYSQL_HOST || 'gateway01.ap-southeast-1.prod.aws.tidbcloud.com';
    const port = Number(process.env.MYSQL_PORT) || 4000;
    const user = process.env.MYSQL_USER || '3BUohDT9KroQ4fj.root';
    const password = process.env.MYSQL_PASSWORD || 'wg633A3OLg8r5bu2';
    const database = process.env.MYSQL_DATABASE || 'mrs_solar';

    mysqlPool = mysql.createPool({
      host,
      port,
      user,
      password,
      database,
      ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
      waitForConnections: true,
      connectionLimit: 15,
      maxIdle: 10,
      idleTimeout: 60000,
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      connectTimeout: 15000
    });

    // Test ping
    await mysqlPool.query('SELECT 1 as test');
    await initMySQLTables();
    console.log('✅ Successfully connected to TiDB Cloud MySQL database & initialized tables!');
    return true;
  } catch (err) {
    console.error('❌ TiDB MySQL connection failed:', err.message);
    mysqlPool = null;
  }

  // 2. Fallback to MongoDB Atlas if MySQL fails
  const mongoUri = process.env.MONGODB_URI;
  if (mongoUri) {
    try {
      console.log('🔄 Connecting to MongoDB Atlas...');
      await mongoose.connect(mongoUri, {
        dbName: 'mrs-solar',
        serverSelectionTimeoutMS: 15000,
        family: 4
      });
      console.log('✅ Successfully connected to MongoDB Atlas (mrs-solar database)!');
      await initMongoIndexes();
      return true;
    } catch (err) {
      console.error('❌ MongoDB Atlas connection failed:', err.message);
      console.warn('⚠️ Operating with local JSON DB fallback so website stays online.');
      return false;
    }
  }

  console.warn('⚠️ No external database credentials found. Running with local JSON database fallback.');
  return false;
}

/**
 * Safe non-mutating database connectivity check for health probes.
 * Never exposes connection strings, credentials, hostnames, or raw SQL errors.
 */
export async function checkDatabaseHealth({ timeoutMs = 4000 } = {}) {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  if (isMySQLConnected()) {
    let timerId = null;
    try {
      await Promise.race([
        mysqlPool.query('SELECT 1 AS ok'),
        new Promise((_, reject) => {
          timerId = setTimeout(() => reject(new Error('DB_PING_TIMEOUT')), timeoutMs);
        })
      ]);
      return {
        status: 'up',
        latencyMs: Date.now() - startedAt,
        checkedAt
      };
    } catch {
      return {
        status: 'down',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        errorCode: 'DATABASE_UNREACHABLE'
      };
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  if (isMongoConnected()) {
    let timerId = null;
    try {
      await Promise.race([
        mongoose.connection.db.admin().ping(),
        new Promise((_, reject) => {
          timerId = setTimeout(() => reject(new Error('DB_PING_TIMEOUT')), timeoutMs);
        })
      ]);
      return {
        status: 'up',
        latencyMs: Date.now() - startedAt,
        checkedAt
      };
    } catch {
      return {
        status: 'down',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        errorCode: 'DATABASE_UNREACHABLE'
      };
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  try {
    await jsonDb.readCollection('users');
    return {
      status: 'degraded',
      latencyMs: Date.now() - startedAt,
      checkedAt,
      errorCode: 'FALLBACK_MODE'
    };
  } catch {
    return {
      status: 'down',
      latencyMs: Date.now() - startedAt,
      checkedAt,
      errorCode: 'DATABASE_UNREACHABLE'
    };
  }
}

export const db = new UnifiedDatabase();
