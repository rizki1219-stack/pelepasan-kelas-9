export type PaymentStatus = 'LUNAS' | 'MENCICIL' | 'BELUM BAYAR';

export interface InstallmentRecord {
  index: number;
  label: string;
  date: string;
  amount: number;
  amountFormatted: string;
}

export interface StudentPaymentRecord {
  id: string;
  no: string;
  nisn: string;
  nama: string;
  kelas: string;
  installments: InstallmentRecord[];
  totalPaid: number;
  remaining: number;
  totalBill: number;
  status: PaymentStatus;
  rawStatus: string;
  note: string;
  progressPercent: number;
}

export interface StudentMatchSummary {
  id: string;
  no: string;
  nisn: string;
  nama: string;
  kelas: string;
  status: PaymentStatus;
  totalPaid: number;
  remaining: number;
}

export interface ClassSummary {
  kelas: string;
  studentCount: number;
  paidCount: number;
  partialCount: number;
  unpaidCount: number;
}

export interface SpreadsheetSummaryResponse {
  classes: string[];
  classSummaries: ClassSummary[];
  totals: {
    studentCount: number;
    paidCount: number;
    partialCount: number;
    unpaidCount: number;
  };
  standardFee: number;
  hasNisnColumn: boolean;
  lastSyncedAt: string;
}

export interface LookupResponse {
  mode: 'single' | 'multiple' | 'empty' | 'nisn_unavailable';
  message: string;
  student?: StudentPaymentRecord;
  matches?: StudentMatchSummary[];
  hasNisnColumn: boolean;
  lastSyncedAt: string;
  query: string;
  kelas: string;
}

export interface TeacherStatusResponse {
  configured: boolean;
  source: 'env' | 'claimed' | 'none';
}

export interface TeacherSourceResponse {
  sheetUrl: string;
  hasNisnColumn: boolean;
  classCount: number;
  studentCount: number;
  lastSyncedAt: string;
}
