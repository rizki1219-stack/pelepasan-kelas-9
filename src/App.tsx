import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronRight,
  Info,
  Lock,
  RefreshCw,
  Search,
} from 'lucide-react';
import { ClassRecapView } from './components/ClassRecapView';
import { GuideView } from './components/GuideView';
import { ReceiptPreviewModal } from './components/ReceiptPreviewModal';
import { StatusLabel } from './components/StatusLabel';
import { StudentResultCard } from './components/StudentResultCard';
import { TeacherAccessModal } from './components/TeacherAccessModal';
import type {
  LookupResponse,
  SpreadsheetSummaryResponse,
  StudentPaymentRecord,
} from './types';
import { formatRupiah, formatSyncTime } from './utils/format';

type ActiveTab = 'cek' | 'rekap' | 'panduan';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('cek');
  const [summary, setSummary] = useState<SpreadsheetSummaryResponse | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const [selectedClass, setSelectedClass] = useState('9A');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResponse | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<StudentPaymentRecord | null>(null);
  const [loadingStudentId, setLoadingStudentId] = useState<string | null>(null);

  const [receiptOpen, setReceiptOpen] = useState(false);
  const [teacherModalOpen, setTeacherModalOpen] = useState(false);
  const [teacherToken, setTeacherToken] = useState<string | null>(null);

  const resultRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const fetchSummary = useCallback(async () => {
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await fetch('/api/summary');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Gagal memuat data pembayaran.');
      }
      const typed = data as SpreadsheetSummaryResponse;
      setSummary(typed);
      setSelectedClass((prev) =>
        typed.classes.length > 0 && !typed.classes.includes(prev) && prev !== 'SEMUA'
          ? typed.classes[0]
          : prev
      );
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : 'Gagal terhubung ke server.'
      );
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  const handleManualSync = async () => {
    setSyncing(true);
    setSummaryError(null);
    try {
      const res = await fetch('/api/sync', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Gagal menyinkronkan ulang data.');
      }
      const typed = data as SpreadsheetSummaryResponse;
      setSummary(typed);

      if (selectedStudent) {
        const sRes = await fetch(`/api/student/${encodeURIComponent(selectedStudent.id)}`);
        if (sRes.ok) {
          const sData = await sRes.json();
          if (sData?.student) {
            setSelectedStudent(sData.student as StudentPaymentRecord);
          }
        }
      }
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : 'Gagal menyinkronkan ulang data.'
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchError(
        summary?.hasNisnColumn
          ? 'Masukkan NISN, nama siswa, atau nomor absen terlebih dahulu.'
          : 'Masukkan nama siswa atau nomor absen terlebih dahulu.'
      );
      inputRef.current?.focus();
      return;
    }

    setSearching(true);
    setSearchError(null);
    setLookupResult(null);
    setSelectedStudent(null);
    setReceiptOpen(false);

    try {
      const params = new URLSearchParams({
        kelas: selectedClass,
        q: trimmed,
      });
      const res = await fetch(`/api/lookup?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Gagal mencari data pembayaran.');
      }
      const result = data as LookupResponse;
      setLookupResult(result);
      if (result.mode === 'single' && result.student) {
        setSelectedStudent(result.student);
      }
      setTimeout(() => {
        resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } catch (err) {
      setSearchError(
        err instanceof Error ? err.message : 'Terjadi kendala saat mencari data.'
      );
    } finally {
      setSearching(false);
    }
  };

  const handlePickMatch = async (studentId: string) => {
    setLoadingStudentId(studentId);
    setSearchError(null);
    try {
      const res = await fetch(`/api/student/${encodeURIComponent(studentId)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Gagal memuat detail pembayaran siswa.');
      }
      setSelectedStudent(data.student as StudentPaymentRecord);
      setTimeout(() => {
        resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    } catch (err) {
      setSearchError(
        err instanceof Error ? err.message : 'Gagal memuat detail siswa.'
      );
    } finally {
      setLoadingStudentId(null);
    }
  };

  const handleResetLookup = () => {
    setQuery('');
    setLookupResult(null);
    setSelectedStudent(null);
    setReceiptOpen(false);
    setSearchError(null);
    setTimeout(() => {
      inputRef.current?.focus();
    }, 50);
  };

  const handleSelectClassFromRecap = (kelas: string) => {
    setSelectedClass(kelas);
    setLookupResult(null);
    setSelectedStudent(null);
    setReceiptOpen(false);
    setSearchError(null);
    setActiveTab('cek');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => {
      inputRef.current?.focus();
    }, 120);
  };

  const hasNisn = summary?.hasNisnColumn ?? false;
  const classOptions = summary?.classes ?? ['9A', '9B', '9C', '9D', '9E', '9F', '9G', '9H'];

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F9FA] text-[#0F172A]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="no-print sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1160px] items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 h-16">
          {/* Zone 1: Single text wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('cek')}
            className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F5C4D] rounded"
          >
            Pelepasan Kelas 9
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav aria-label="Navigasi utama" className="hidden sm:flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('cek')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'cek'
                  ? 'border-[#0F5C4D] text-[#0F5C4D]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Cek Tagihan
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('rekap')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'rekap'
                  ? 'border-[#0F5C4D] text-[#0F5C4D]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Rekap Kelas
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('panduan')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'panduan'
                  ? 'border-[#0F5C4D] text-[#0F5C4D]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Panduan
            </button>
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            onClick={handleManualSync}
            disabled={syncing}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F5C4D] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 shrink-0 ${syncing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{syncing ? 'Memuat...' : 'Muat Ulang'}</span>
          </button>
        </div>

        {/* Mobile compact nav strip */}
        <nav
          aria-label="Navigasi seluler"
          className="flex sm:hidden items-center border-t border-slate-100 px-4 gap-5 text-xs font-medium overflow-x-auto h-10"
        >
          <button
            type="button"
            onClick={() => setActiveTab('cek')}
            className={`h-full border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'cek'
                ? 'border-[#0F5C4D] text-[#0F5C4D]'
                : 'border-transparent text-slate-600'
            }`}
          >
            Cek Tagihan
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('rekap')}
            className={`h-full border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'rekap'
                ? 'border-[#0F5C4D] text-[#0F5C4D]'
                : 'border-transparent text-slate-600'
            }`}
          >
            Rekap Kelas
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('panduan')}
            className={`h-full border-b-2 whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'panduan'
                ? 'border-[#0F5C4D] text-[#0F5C4D]'
                : 'border-transparent text-slate-600'
            }`}
          >
            Panduan
          </button>
        </nav>
      </header>

      <main className="mx-auto w-full max-w-[1160px] flex-1 px-4 sm:px-6 py-8 sm:py-12">
        {summaryError && (
          <div
            role="alert"
            className="no-print mb-6 flex flex-col gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-5 py-4 text-sm text-[#991B1B] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{summaryError}</span>
            </div>
            <button
              type="button"
              onClick={fetchSummary}
              className="text-xs font-semibold text-[#991B1B] underline hover:no-underline whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
            >
              Coba Lagi
            </button>
          </div>
        )}

        {activeTab === 'cek' && (
          <div className="space-y-8">
            {/* Hero 2-column split */}
            <section className="no-print grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
              {/* Left prose anchor */}
              <div className="lg:col-span-6 flex flex-col justify-center">
                <p className="text-xs font-medium text-slate-500">
                  Informasi resmi pelepasan siswa
                  {summary ? ` · ${summary.classes.length} kelas (${summary.classes[0]}–${summary.classes[summary.classes.length - 1]})` : ''}
                  {summary ? ` · ${summary.totals.studentCount} siswa` : ''}
                </p>

                <h1 className="font-display mt-3 text-[clamp(2rem,3.6vw,3.15rem)] font-bold leading-[1.12] tracking-tight text-slate-900 text-balance">
                  Cek Status Pembayaran Pelepasan Kelas 9
                </h1>

                <p className="mt-4 max-w-xl text-base leading-relaxed text-slate-600">
                  Orang tua dan siswa dapat memeriksa status pelunasan, rincian cicilan, dan sisa tagihan kegiatan pelepasan kelas 9, serta melihat dan mengunduh bukti pembayaran.
                </p>

                {summary && (
                  <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span>
                      Tagihan standar:{' '}
                      <strong className="font-mono tabular-nums font-medium text-slate-800">
                        {formatRupiah(summary.standardFee)}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Diperbarui {formatSyncTime(summary.lastSyncedAt)}</span>
                  </div>
                )}
              </div>

              {/* Right focal search card */}
              <div className="lg:col-span-6">
                <div className="h-full rounded-xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col justify-center">
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    Formulir Pencarian Siswa
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    {hasNisn
                      ? 'Pilih kelas lalu ketik NISN, nama lengkap, atau nomor absen siswa.'
                      : 'Pilih kelas lalu ketik nama siswa atau nomor absen sesuai daftar kelas.'}
                  </p>

                  <form onSubmit={handleLookup} className="mt-5 space-y-4">
                    <div>
                      <label
                        htmlFor="kelas-select"
                        className="block text-sm font-medium text-slate-800 mb-1.5"
                      >
                        Kelas
                      </label>
                      <select
                        id="kelas-select"
                        value={selectedClass}
                        onChange={(e) => setSelectedClass(e.target.value)}
                        className="block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 focus:border-[#0F5C4D] focus:outline-none focus:ring-2 focus:ring-[#0F5C4D]/20"
                      >
                        {classOptions.map((cls) => (
                          <option key={cls} value={cls}>
                            Kelas {cls}
                          </option>
                        ))}
                        <option value="SEMUA">Semua Kelas</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="identitas-input"
                        className="block text-sm font-medium text-slate-800 mb-1.5"
                      >
                        {hasNisn ? 'NISN / Nama Siswa / No. Absen' : 'Nama Siswa / No. Absen (atau NISN)'}
                      </label>
                      <div className="relative">
                        <Search
                          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400"
                          aria-hidden="true"
                        />
                        <input
                          ref={inputRef}
                          id="identitas-input"
                          type="text"
                          value={query}
                          onChange={(e) => {
                            setQuery(e.target.value);
                            if (searchError) setSearchError(null);
                          }}
                          placeholder={
                            hasNisn
                              ? 'Contoh: 0091234567 atau nama siswa'
                              : 'Contoh: Fathir Maulana atau no. absen 12'
                          }
                          autoComplete="off"
                          className="block w-full min-h-[46px] rounded-lg border border-slate-300 bg-white pl-10 pr-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F5C4D] focus:outline-none focus:ring-2 focus:ring-[#0F5C4D]/20"
                        />
                      </div>
                    </div>

                    {searchError && (
                      <p role="alert" className="text-xs font-medium text-[#B91C1C]">
                        {searchError}
                      </p>
                    )}

                    <button
                      type="submit"
                      disabled={searching}
                      className="flex w-full min-h-[46px] items-center justify-center gap-2 rounded-lg bg-[#0F5C4D] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0B473B] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F5C4D] transition-colors cursor-pointer"
                    >
                      <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{searching ? 'Mencari Data...' : 'Cek Status Pembayaran'}</span>
                    </button>
                  </form>

                  {/* Honest note regarding NISN availability without exposing spreadsheet info */}
                  {summary && !summary.hasNisnColumn && (
                    <div className="mt-5 flex items-start gap-2 border-t border-slate-100 pt-4 text-xs leading-relaxed text-slate-600">
                      <Info className="h-4 w-4 mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span>
                        Data NISN belum tersedia saat ini. Gunakan <strong>Nama Siswa</strong> atau{' '}
                        <strong>No. Absen</strong> untuk mencari. Pencarian NISN otomatis aktif setelah sekolah melengkapi data.
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Lookup Result Region */}
            <div ref={resultRef} className="scroll-mt-20">
              {selectedStudent && (
                <div className={receiptOpen ? 'no-print' : ''}>
                  <StudentResultCard
                    student={selectedStudent}
                    lastSyncedAt={lookupResult?.lastSyncedAt || summary?.lastSyncedAt || ''}
                    onReset={handleResetLookup}
                    onOpenReceipt={() => setReceiptOpen(true)}
                  />
                </div>
              )}

              {!selectedStudent && lookupResult?.mode === 'multiple' && lookupResult.matches && (
                <section
                  aria-label="Daftar siswa yang cocok"
                  className="no-print rounded-xl border border-slate-200 bg-white overflow-hidden"
                >
                  <div className="border-b border-slate-200 px-6 py-4 sm:px-8">
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      Pilih Nama Siswa
                    </h2>
                    <p className="mt-0.5 text-sm text-slate-600">{lookupResult.message}</p>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {lookupResult.matches.map((match) => (
                      <button
                        key={match.id}
                        type="button"
                        onClick={() => handlePickMatch(match.id)}
                        disabled={loadingStudentId === match.id}
                        className="flex w-full items-center justify-between gap-4 px-6 py-4 sm:px-8 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#0F5C4D] transition-colors cursor-pointer disabled:opacity-60"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 truncate">
                            {match.nama}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            Kelas {match.kelas} · No. Absen{' '}
                            <span className="font-mono tabular-nums">{match.no}</span>
                            {match.nisn ? (
                              <>
                                {' '}· NISN{' '}
                                <span className="font-mono tabular-nums">{match.nisn}</span>
                              </>
                            ) : null}
                          </p>
                        </div>

                        <div className="flex items-center gap-4 shrink-0">
                          <div className="hidden sm:block text-right">
                            <StatusLabel status={match.status} />
                            <p className="font-mono tabular-nums text-xs text-slate-500 mt-0.5">
                              Sisa {formatRupiah(match.remaining)}
                            </p>
                          </div>
                          <ChevronRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {!selectedStudent && lookupResult?.mode === 'nisn_unavailable' && (
                <section
                  role="status"
                  className="no-print rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-6 py-5 sm:px-8"
                >
                  <div className="flex items-start gap-3">
                    <Info className="h-5 w-5 text-[#B45309] mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <h2 className="font-display text-base font-semibold text-slate-900">
                        Pencarian NISN Belum Tersedia
                      </h2>
                      <p className="mt-1 text-sm text-slate-700 leading-relaxed max-w-2xl">
                        {lookupResult.message}
                      </p>
                      <button
                        type="button"
                        onClick={handleResetLookup}
                        className="mt-3 text-sm font-semibold text-[#0F5C4D] hover:underline cursor-pointer"
                      >
                        Cari dengan Nama Siswa atau No. Absen
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {!selectedStudent && lookupResult?.mode === 'empty' && (
                <section
                  role="status"
                  className="no-print rounded-xl border border-slate-200 bg-white px-6 py-6 sm:px-8"
                >
                  <div className="flex items-start gap-3">
                    <AlertCircle className="h-5 w-5 text-slate-500 mt-0.5 shrink-0" aria-hidden="true" />
                    <div>
                      <h2 className="font-display text-base font-semibold text-slate-900">
                        Data Tidak Ditemukan
                      </h2>
                      <p className="mt-1 text-sm text-slate-600 max-w-xl">
                        {lookupResult.message}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedClass('SEMUA');
                          inputRef.current?.focus();
                        }}
                        className="mt-3 text-sm font-semibold text-[#0F5C4D] hover:underline cursor-pointer"
                      >
                        Coba cari di Semua Kelas
                      </button>
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>
        )}

        {activeTab === 'rekap' && (
          <ClassRecapView
            summary={summary}
            loading={summaryLoading}
            onSelectClass={handleSelectClassFromRecap}
          />
        )}

        {activeTab === 'panduan' && (
          <GuideView
            hasNisnColumn={hasNisn}
            standardFee={summary?.standardFee || 0}
            classCount={summary?.classes.length || 8}
            onGoToLookup={() => setActiveTab('cek')}
          />
        )}
      </main>

      <footer className="no-print border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1160px] flex-col gap-2 px-4 sm:px-6 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
          <p>
            Portal Pembayaran Pelepasan Kelas 9
            {summary?.lastSyncedAt ? ` · Diperbarui ${formatSyncTime(summary.lastSyncedAt)}` : ''}
          </p>

          <button
            type="button"
            onClick={() => setTeacherModalOpen(true)}
            className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-[#0F5C4D] hover:underline whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F5C4D] rounded"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{teacherToken ? 'Panel Guru' : 'Akses Guru'}</span>
          </button>
        </div>
      </footer>

      {receiptOpen && selectedStudent && (
        <ReceiptPreviewModal
          student={selectedStudent}
          lastSyncedAt={lookupResult?.lastSyncedAt || summary?.lastSyncedAt || ''}
          onClose={() => setReceiptOpen(false)}
        />
      )}

      {teacherModalOpen && (
        <TeacherAccessModal
          token={teacherToken}
          onTokenChange={setTeacherToken}
          onDataSynced={handleManualSync}
          onClose={() => setTeacherModalOpen(false)}
        />
      )}
    </div>
  );
}
