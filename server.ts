import 'dotenv/config';
import crypto from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  ClassSummary,
  InstallmentRecord,
  LookupResponse,
  PaymentStatus,
  SpreadsheetSummaryResponse,
  StudentMatchSummary,
  StudentPaymentRecord,
  TeacherSourceResponse,
  TeacherStatusResponse,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SHEET_ID = '1aNIQnfniVgTYgQZGgcCtl7vmTnMQyG33XggMTwyFMF4';
const SHEET_ID = (process.env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?usp=sharing`;
const CACHE_TTL_MS = 45_000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

interface SheetTab {
  name: string;
  gid: string;
}

const FALLBACK_TABS: SheetTab[] = [
  { name: '9A', gid: '1838648190' },
  { name: '9B', gid: '623271582' },
  { name: '9C', gid: '1986599690' },
  { name: '9D', gid: '648884408' },
  { name: '9E', gid: '320004681' },
  { name: '9F', gid: '794017380' },
  { name: '9G', gid: '145619420' },
  { name: '9H', gid: '476981125' },
];

interface SyncCache {
  students: StudentPaymentRecord[];
  classes: string[];
  classSummaries: ClassSummary[];
  totals: SpreadsheetSummaryResponse['totals'];
  standardFee: number;
  hasNisnColumn: boolean;
  lastSyncedAt: string;
  fetchedAtMs: number;
}

let cache: SyncCache | null = null;
let inFlightSync: Promise<SyncCache> | null = null;

// Teacher authentication state (server-side only; env TEACHER_PASSWORD takes precedence)
interface ClaimedPassword {
  salt: string;
  hashHex: string;
}

let claimedPassword: ClaimedPassword | null = null;
const teacherSessions = new Map<string, number>(); // token -> expiresAtMs
const loginAttempts = new Map<string, { count: number; resetAtMs: number }>();

function hashPassword(password: string, saltHex?: string): ClaimedPassword {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hashHex: derived };
}

function safeEqualStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getEnvTeacherPassword(): string {
  return (process.env.TEACHER_PASSWORD || '').trim();
}

function getTeacherConfigStatus(): TeacherStatusResponse {
  if (getEnvTeacherPassword().length > 0) {
    return { configured: true, source: 'env' };
  }
  if (claimedPassword) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'none' };
}

function verifyTeacherPassword(candidate: string): boolean {
  const envPass = getEnvTeacherPassword();
  if (envPass.length > 0) {
    return safeEqualStrings(candidate, envPass);
  }
  if (claimedPassword) {
    const derived = crypto.scryptSync(candidate, claimedPassword.salt, 64);
    const expected = Buffer.from(claimedPassword.hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  return false;
}

function issueTeacherToken(): string {
  // Prune expired sessions
  const now = Date.now();
  for (const [tok, exp] of teacherSessions.entries()) {
    if (exp <= now) teacherSessions.delete(tok);
  }
  const token = crypto.randomBytes(32).toString('hex');
  teacherSessions.set(token, now + SESSION_TTL_MS);
  return token;
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

function requireTeacherAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Sesi guru tidak ditemukan. Silakan masuk terlebih dahulu.' });
    return;
  }
  const expiresAt = teacherSessions.get(token);
  if (!expiresAt || expiresAt <= Date.now()) {
    if (token) teacherSessions.delete(token);
    res.status(401).json({ error: 'Sesi guru telah berakhir. Silakan masuk kembali.' });
    return;
  }
  next();
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAtMs <= now) {
    loginAttempts.set(ip, { count: 1, resetAtMs: now + 60_000 });
    return true;
  }
  if (entry.count >= 8) {
    return false;
  }
  entry.count++;
  return true;
}

function parseCsv(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

function parseRupiah(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.trim();
  if (!cleaned || cleaned === '-') return 0;
  const normalized = cleaned
    .replace(/rp/gi, '')
    .replace(/\s+/g, '')
    .replace(/,00$/, '')
    .replace(/[^\d-]/g, '');
  const val = Number.parseInt(normalized, 10);
  return Number.isFinite(val) ? Math.max(0, val) : 0;
}

function formatRupiah(amount: number): string {
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeStatus(rawStatus: string, totalPaid: number, remaining: number): PaymentStatus {
  const upper = rawStatus.toUpperCase().trim();
  if (upper.includes('LUNAS') && !upper.includes('BELUM')) return 'LUNAS';
  if (upper.includes('CICIL') || upper.includes('ANGSUR') || upper.includes('SEBAGIAN')) return 'MENCICIL';
  if (upper.includes('BELUM')) return 'BELUM BAYAR';

  if (remaining === 0 && totalPaid > 0) return 'LUNAS';
  if (totalPaid > 0 && remaining > 0) return 'MENCICIL';
  return 'BELUM BAYAR';
}

function isSummaryTab(name: string): boolean {
  const upper = name.toUpperCase().trim();
  return (
    upper.includes('REKAP') ||
    upper.includes('RINGKAS') ||
    upper.includes('SUMMARY') ||
    upper.includes('TOTAL') ||
    upper.includes('PETUNJUK')
  );
}

async function discoverTabs(): Promise<SheetTab[]> {
  try {
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/htmlview`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`htmlview status ${res.status}`);
    }
    const html = await res.text();
    const tabs: SheetTab[] = [];
    const regex = /items\.push\(\{name:\s*"([^"]+)"[^}]*gid:\s*"(\d+)"/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      const name = match[1].trim();
      const gid = match[2].trim();
      if (!isSummaryTab(name) && !tabs.some((t) => t.gid === gid)) {
        tabs.push({ name, gid });
      }
    }
    if (tabs.length > 0) {
      return tabs;
    }
  } catch {
    // Fall back to known class tabs if htmlview structure changes
  }
  return FALLBACK_TABS;
}

function parseClassRows(
  rows: string[][],
  tabName: string
): { students: StudentPaymentRecord[]; hasNisnHeader: boolean } {
  if (rows.length < 2) {
    return { students: [], hasNisnHeader: false };
  }

  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const joined = rows[i].map(normalizeHeader);
    if (joined.some((c) => c.includes('nama'))) {
      headerRowIdx = i;
      break;
    }
  }

  const headers = rows[headerRowIdx].map(normalizeHeader);
  const findCol = (predicate: (h: string) => boolean): number => headers.findIndex(predicate);

  const nisnIdx = findCol(
    (h) => h === 'nisn' || h.includes('nisn') || h === 'nis' || h === 'no induk' || h.includes('nomor induk')
  );
  const noIdx = findCol((h) => h === 'no' || h === 'no.' || h === 'no absen' || h === 'nomor');
  const namaIdx = findCol((h) => h.includes('nama siswa') || h.includes('nama lengkap') || h === 'nama');
  const kelasIdx = findCol((h) => h === 'kelas' || h.includes('kelas'));
  const totalPaidIdx = findCol((h) => h.includes('total terbayar') || h === 'terbayar' || h.includes('jumlah bayar'));
  const remainingIdx = findCol((h) => h.includes('sisa tagihan') || h.includes('sisa') || h.includes('tunggakan'));
  const statusIdx = findCol((h) => h.includes('status'));
  const noteIdx = findCol((h) => h.includes('catatan') || h.includes('keterangan') || h === 'ket');

  const installmentCols: Array<{ index: number; dateIdx: number; amountIdx: number }> = [];
  for (let c = 0; c < headers.length; c++) {
    const h = headers[c];
    const nominalMatch = h.match(/(?:nominal\s*)?cicilan\s*(\d+)/);
    if (nominalMatch && !h.includes('tanggal') && !h.includes('tgl')) {
      const idxNum = Number.parseInt(nominalMatch[1], 10);
      const dateIdx = headers.findIndex(
        (dh) => (dh.includes('tanggal') || dh.includes('tgl')) && dh.includes(`cicilan ${idxNum}`)
      );
      installmentCols.push({ index: idxNum, dateIdx, amountIdx: c });
    }
  }
  installmentCols.sort((a, b) => a.index - b.index);

  const students: StudentPaymentRecord[] = [];
  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const cols = rows[r];
    const nama = (namaIdx >= 0 ? cols[namaIdx] : '')?.trim() || '';
    if (!nama || nama.toUpperCase().startsWith('TOTAL')) continue;

    const no = (noIdx >= 0 ? cols[noIdx] : String(r - headerRowIdx))?.trim() || String(r - headerRowIdx);
    const nisn = (nisnIdx >= 0 ? cols[nisnIdx] : '')?.trim() || '';
    const kelas = (kelasIdx >= 0 ? cols[kelasIdx] : tabName)?.trim() || tabName;

    const installments: InstallmentRecord[] = installmentCols.map((col) => {
      const amount = parseRupiah(cols[col.amountIdx]);
      const date = (col.dateIdx >= 0 ? cols[col.dateIdx] : '')?.trim() || '';
      return {
        index: col.index,
        label: `Cicilan ${col.index}`,
        date,
        amount,
        amountFormatted: amount > 0 ? formatRupiah(amount) : '-',
      };
    });

    const sumInstallments = installments.reduce((acc, item) => acc + item.amount, 0);
    const totalPaid = totalPaidIdx >= 0 ? parseRupiah(cols[totalPaidIdx]) : sumInstallments;
    const remaining = remainingIdx >= 0 ? parseRupiah(cols[remainingIdx]) : 0;
    const totalBill = totalPaid + remaining;
    const rawStatus = (statusIdx >= 0 ? cols[statusIdx] : '')?.trim() || '';
    const status = normalizeStatus(rawStatus, totalPaid, remaining);
    const note = (noteIdx >= 0 ? cols[noteIdx] : '')?.trim() || '';
    const progressPercent = totalBill > 0 ? Math.min(100, Math.round((totalPaid / totalBill) * 100)) : 0;

    students.push({
      id: `${kelas.toUpperCase()}-${no}-${r}`,
      no,
      nisn,
      nama,
      kelas,
      installments,
      totalPaid,
      remaining,
      totalBill,
      status,
      rawStatus: rawStatus || status,
      note,
      progressPercent,
    });
  }

  return { students, hasNisnHeader: nisnIdx >= 0 };
}

async function fetchSpreadsheetData(): Promise<SyncCache> {
  const tabs = await discoverTabs();
  const tabResults = await Promise.all(
    tabs.map(async (tab) => {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${tab.gid}`;
      const res = await fetch(csvUrl, { signal: AbortSignal.timeout(12_000) });
      if (!res.ok) {
        throw new Error(`Gagal memuat data kelas ${tab.name}.`);
      }
      const csvText = await res.text();
      const rows = parseCsv(csvText);
      const parsed = parseClassRows(rows, tab.name);
      return { tabName: tab.name, ...parsed };
    })
  );

  const students: StudentPaymentRecord[] = [];
  const classes: string[] = [];
  const classSummaries: ClassSummary[] = [];
  const feeFreq = new Map<number, number>();
  let hasNisnColumn = false;

  for (const result of tabResults) {
    if (result.hasNisnHeader) hasNisnColumn = true;
    if (result.students.length === 0) continue;

    classes.push(result.tabName);
    let paidCount = 0;
    let partialCount = 0;
    let unpaidCount = 0;

    for (const s of result.students) {
      if (s.nisn) hasNisnColumn = true;
      students.push(s);
      if (s.status === 'LUNAS') paidCount++;
      else if (s.status === 'MENCICIL') partialCount++;
      else unpaidCount++;

      if (s.totalBill > 0) {
        feeFreq.set(s.totalBill, (feeFreq.get(s.totalBill) || 0) + 1);
      }
    }

    classSummaries.push({
      kelas: result.tabName,
      studentCount: result.students.length,
      paidCount,
      partialCount,
      unpaidCount,
    });
  }

  let standardFee = 0;
  let maxFreq = 0;
  for (const [fee, count] of feeFreq.entries()) {
    if (count > maxFreq) {
      maxFreq = count;
      standardFee = fee;
    }
  }

  const synced: SyncCache = {
    students,
    classes,
    classSummaries,
    totals: {
      studentCount: students.length,
      paidCount: classSummaries.reduce((acc, c) => acc + c.paidCount, 0),
      partialCount: classSummaries.reduce((acc, c) => acc + c.partialCount, 0),
      unpaidCount: classSummaries.reduce((acc, c) => acc + c.unpaidCount, 0),
    },
    standardFee,
    hasNisnColumn,
    lastSyncedAt: new Date().toISOString(),
    fetchedAtMs: Date.now(),
  };

  cache = synced;
  return synced;
}

async function getData(forceRefresh = false): Promise<SyncCache> {
  if (!forceRefresh && cache && Date.now() - cache.fetchedAtMs < CACHE_TTL_MS) {
    return cache;
  }
  if (inFlightSync) {
    return inFlightSync;
  }
  inFlightSync = fetchSpreadsheetData().finally(() => {
    inFlightSync = null;
  });
  return inFlightSync;
}

function toSummaryPayload(data: SyncCache): SpreadsheetSummaryResponse {
  // Never include sheetUrl or spreadsheet ID in public responses
  return {
    classes: data.classes,
    classSummaries: data.classSummaries,
    totals: data.totals,
    standardFee: data.standardFee,
    hasNisnColumn: data.hasNisnColumn,
    lastSyncedAt: data.lastSyncedAt,
  };
}

function toMatchSummary(s: StudentPaymentRecord): StudentMatchSummary {
  return {
    id: s.id,
    no: s.no,
    nisn: s.nisn,
    nama: s.nama,
    kelas: s.kelas,
    status: s.status,
    totalPaid: s.totalPaid,
    remaining: s.remaining,
  };
}

function normalizeQuery(str: string): string {
  return str.toLowerCase().replace(/\s+/g, ' ').trim();
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '16kb' }));

// Public endpoints (zero spreadsheet URL exposure)
app.get('/api/summary', async (_req: Request, res: Response) => {
  try {
    const data = await getData(false);
    res.json(toSummaryPayload(data));
  } catch (err) {
    if (cache) {
      res.json(toSummaryPayload(cache));
      return;
    }
    const message = err instanceof Error ? err.message : 'Gagal memuat data pembayaran.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/sync', async (_req: Request, res: Response) => {
  try {
    const data = await getData(true);
    res.json(toSummaryPayload(data));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memperbarui data pembayaran.';
    res.status(502).json({ error: message });
  }
});

app.get('/api/student/:id', async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || '').trim();
    const data = await getData(false);
    const student = data.students.find((s) => s.id === id);
    if (!student) {
      res.status(404).json({ error: 'Data siswa tidak ditemukan.' });
      return;
    }
    res.json({
      student,
      hasNisnColumn: data.hasNisnColumn,
      lastSyncedAt: data.lastSyncedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mengambil detail siswa.';
    res.status(502).json({ error: message });
  }
});

app.get('/api/lookup', async (req: Request, res: Response) => {
  try {
    const kelasParam = String(req.query.kelas || '').trim().toUpperCase();
    const rawQuery = String(req.query.q || '').trim();
    const q = normalizeQuery(rawQuery);

    if (!kelasParam) {
      res.status(400).json({ error: 'Silakan pilih kelas terlebih dahulu.' });
      return;
    }
    if (!rawQuery) {
      res.status(400).json({
        error: 'Silakan masukkan NISN, nama siswa, atau nomor absen.',
      });
      return;
    }

    const data = await getData(false);
    const scoped =
      kelasParam === 'SEMUA'
        ? data.students
        : data.students.filter((s) => s.kelas.toUpperCase() === kelasParam);

    if (scoped.length === 0) {
      const payload: LookupResponse = {
        mode: 'empty',
        message: `Kelas ${kelasParam} tidak ditemukan dalam data sekolah.`,
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    const cleanDigits = rawQuery.replace(/\D/g, '');
    const isNumericOnly = /^\d+$/.test(rawQuery.replace(/\s+/g, ''));

    // 1. Exact NISN match
    if (data.hasNisnColumn && cleanDigits.length >= 4) {
      const nisnMatches = scoped.filter((s) => {
        const sDigits = s.nisn.replace(/\D/g, '');
        return sDigits && sDigits === cleanDigits;
      });
      if (nisnMatches.length === 1) {
        const payload: LookupResponse = {
          mode: 'single',
          message: 'Data siswa ditemukan berdasarkan NISN.',
          student: nisnMatches[0],
          hasNisnColumn: data.hasNisnColumn,
          lastSyncedAt: data.lastSyncedAt,
          query: rawQuery,
          kelas: kelasParam,
        };
        res.json(payload);
        return;
      }
      if (nisnMatches.length > 1) {
        const payload: LookupResponse = {
          mode: 'multiple',
          message: `Ditemukan ${nisnMatches.length} data dengan NISN tersebut. Silakan pilih siswa.`,
          matches: nisnMatches.slice(0, 12).map(toMatchSummary),
          hasNisnColumn: data.hasNisnColumn,
          lastSyncedAt: data.lastSyncedAt,
          query: rawQuery,
          kelas: kelasParam,
        };
        res.json(payload);
        return;
      }
    }

    // 2. Numeric ID resembling NISN when NISN column is not yet populated
    if (isNumericOnly && cleanDigits.length >= 5 && !data.hasNisnColumn) {
      const payload: LookupResponse = {
        mode: 'nisn_unavailable',
        message:
          'Pencarian dengan NISN belum tersedia karena data NISN belum dimasukkan oleh pihak sekolah. Silakan gunakan Nama Siswa atau Nomor Absen (misalnya 12).',
        hasNisnColumn: false,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    // 3. Exact No. Absen match inside selected class
    if (isNumericOnly && kelasParam !== 'SEMUA') {
      const numVal = Number.parseInt(cleanDigits, 10);
      const absenMatch = scoped.find((s) => Number.parseInt(s.no, 10) === numVal);
      if (absenMatch) {
        const payload: LookupResponse = {
          mode: 'single',
          message: `Data siswa ditemukan untuk No. Absen ${numVal} di kelas ${absenMatch.kelas}.`,
          student: absenMatch,
          hasNisnColumn: data.hasNisnColumn,
          lastSyncedAt: data.lastSyncedAt,
          query: rawQuery,
          kelas: kelasParam,
        };
        res.json(payload);
        return;
      }
    }

    // 4. Name search
    if (q.length < 2) {
      const payload: LookupResponse = {
        mode: 'empty',
        message: 'Masukkan minimal 2 huruf nama siswa atau nomor absen yang sesuai.',
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    if (kelasParam === 'SEMUA' && q.length < 3) {
      const payload: LookupResponse = {
        mode: 'empty',
        message: 'Untuk pencarian semua kelas, masukkan minimal 3 huruf nama siswa atau pilih kelas spesifik.',
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    const tokens = q.split(' ').filter(Boolean);
    const nameMatches = scoped.filter((s) => {
      const normalizedName = normalizeQuery(s.nama);
      return tokens.every((tok) => normalizedName.includes(tok));
    });

    const exactMatch = nameMatches.find((s) => normalizeQuery(s.nama) === q);
    if (exactMatch) {
      const payload: LookupResponse = {
        mode: 'single',
        message: 'Data pembayaran siswa ditemukan.',
        student: exactMatch,
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    if (nameMatches.length === 1) {
      const payload: LookupResponse = {
        mode: 'single',
        message: 'Data pembayaran siswa ditemukan.',
        student: nameMatches[0],
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    if (nameMatches.length > 1) {
      const payload: LookupResponse = {
        mode: 'multiple',
        message: `Ditemukan ${nameMatches.length} siswa yang cocok. Silakan pilih nama yang sesuai.`,
        matches: nameMatches.slice(0, 12).map(toMatchSummary),
        hasNisnColumn: data.hasNisnColumn,
        lastSyncedAt: data.lastSyncedAt,
        query: rawQuery,
        kelas: kelasParam,
      };
      res.json(payload);
      return;
    }

    const payload: LookupResponse = {
      mode: 'empty',
      message:
        kelasParam === 'SEMUA'
          ? `Tidak ditemukan siswa dengan kata kunci "${rawQuery}" di seluruh kelas.`
          : `Tidak ditemukan siswa dengan kata kunci "${rawQuery}" di kelas ${kelasParam}. Pastikan kelas dan ejaan nama sudah benar.`,
      hasNisnColumn: data.hasNisnColumn,
      lastSyncedAt: data.lastSyncedAt,
      query: rawQuery,
      kelas: kelasParam,
    };
    res.json(payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal mencari data pembayaran.';
    res.status(502).json({ error: message });
  }
});

// Teacher-only routes (spreadsheet source URL never leaves server without auth)
app.get('/api/teacher/status', (_req: Request, res: Response) => {
  res.json(getTeacherConfigStatus());
});

app.post('/api/teacher/setup', (req: Request, res: Response) => {
  const status = getTeacherConfigStatus();
  if (status.configured) {
    res.status(409).json({
      error: 'Kata sandi guru sudah dikonfigurasi. Silakan masuk menggunakan kata sandi tersebut.',
    });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (password.length < 6) {
    res.status(400).json({ error: 'Kata sandi guru minimal terdiri dari 6 karakter.' });
    return;
  }

  claimedPassword = hashPassword(password);
  const token = issueTeacherToken();
  res.json({ token, source: 'claimed' });
});

app.post('/api/teacher/login', (req: Request, res: Response) => {
  const ip = req.ip || 'unknown';
  if (!checkRateLimit(ip)) {
    res.status(429).json({
      error: 'Terlalu banyak percobaan masuk. Silakan tunggu 1 menit lalu coba kembali.',
    });
    return;
  }

  const status = getTeacherConfigStatus();
  if (!status.configured) {
    res.status(400).json({
      error: 'Kata sandi guru belum dibuat. Silakan atur kata sandi terlebih dahulu.',
    });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (!password) {
    res.status(400).json({ error: 'Masukkan kata sandi guru.' });
    return;
  }

  if (!verifyTeacherPassword(password)) {
    res.status(401).json({ error: 'Kata sandi guru tidak sesuai.' });
    return;
  }

  const token = issueTeacherToken();
  res.json({ token, source: status.source });
});

app.post('/api/teacher/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (token) {
    teacherSessions.delete(token);
  }
  res.json({ ok: true });
});

app.get('/api/teacher/source', requireTeacherAuth, async (_req: Request, res: Response) => {
  try {
    const data = await getData(false);
    const payload: TeacherSourceResponse = {
      sheetUrl: SHEET_URL,
      hasNisnColumn: data.hasNisnColumn,
      classCount: data.classes.length,
      studentCount: data.totals.studentCount,
      lastSyncedAt: data.lastSyncedAt,
    };
    res.json(payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal memuat informasi sumber data.';
    res.status(502).json({ error: message });
  }
});

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(__dirname, 'dist');

  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server berjalan di http://localhost:${port}`);
    getData(false).catch(() => {});
  });
}

startServer();
