// db.js — قاعدة بيانات SQLite لكل بيانات المنصة
import Database from "better-sqlite3";

const db = new Database("baitna.db");
db.pragma("journal_mode = WAL");

// ===== الجداول =====
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- مخزن عام (key-value) للبيانات المشتركة بين الزوجين: الأهداف، المحاضر، الفعاليات...
CREATE TABLE IF NOT EXISTS shared_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- دفتر المعاملات المالية (موزّع بالشهر)
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER,
  date TEXT,
  ym TEXT,
  descr TEXT,
  ar TEXT,
  cat TEXT,
  amount REAL,
  account TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- بيانات الشهر (الراتب لكل شهر)
CREATE TABLE IF NOT EXISTS month_meta (
  ym TEXT PRIMARY KEY,
  salary REAL DEFAULT 0
);

-- ذاكرة التصنيفات والأسماء (مفتاح المحل -> تصنيف/اسم عربي)
CREATE TABLE IF NOT EXISTS merchant_memory (
  mkey TEXT PRIMARY KEY,
  cat TEXT,
  ar TEXT
);

-- سجل الملفات المرفوعة
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  account TEXT,
  file_name TEXT,
  count INTEGER,
  saved_at TEXT
);

-- نسخ احتياطية كاملة للمنصة (لقطة كل البيانات بصيغة JSON)
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT,
  data TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// ===== مستخدمون افتراضيون (سليمان وإسراء) عند أول تشغيل =====
const userCount = db.prepare("SELECT COUNT(*) c FROM users").get().c;
if (userCount === 0) {
  const insert = db.prepare("INSERT INTO users (name, password_hash) VALUES (?, ?)");
  // دخول بدون كلمة مرور — حقل password_hash محفوظ بقيمة ثابتة غير مستخدمة فعلياً
  insert.run("سليمان", "no-password");
  insert.run("إسراء", "no-password");
  console.log("✓ أنشئ المستخدمان الافتراضيان (سليمان/إسراء) — دخول مباشر بدون كلمة مرور");
}

export default db;
