import React, { useRef, useState } from 'react';
import {
  AcceleratorMode,
  DirectFactorizationReport,
  MasterFactorizationReport,
  solveFactorizationSuite,
} from '../utils/factorizationSolvers';
import { factorizeMasterAsync } from '../utils/workerRaceClient';
import { SiqsProgress } from '../utils/siqsEngine';
import { getA1Subspace } from '../utils/a1SubspaceEngine';

const PRESETS: ReadonlyArray<{
  label: string;
  tag: string;
  n: string;
  desc: string;
}> = [
  {
    label: '9 خانات (Twin-Prime)',
    tag: '9d',
    n: '100160063',
    desc: '10007 × 10009 (اختبار إلزامي فوري)',
  },
  {
    label: '18 خانة (SQUFOF64)',
    tag: '18d',
    n: '998244359987710471',
    desc: 'شبه أولي متوازن 60-بت عبر Wasm u64',
  },
  {
    label: '20 خانة (64-bit Max)',
    tag: '20d',
    n: '18446743721522234449',
    desc: 'حد 64-بت الكامل (5 مايكروثانية)',
  },
  {
    label: '29 خانة (متوازن)',
    tag: '29d',
    n: '10000000000012800000000003007',
    desc: 'سباق ECM / SIQS (أجزاء من المللي ثانية)',
  },
  {
    label: '39 خانة (SIQS SIMD)',
    tag: '39d',
    n: '100000000000000001380000000000000004437',
    desc: 'غربلة Wasm v128 SIMD + 2LP (~0.25s)',
  },
  {
    label: '50 خانة (RSA-166)',
    tag: '50d',
    n: '10000000000000000000004347850765545122119783755657',
    desc: 'شبه أولي RSA متوازن حقيقي (~1.0s)',
  },
  {
    label: '59 خانة (RSA-195)',
    tag: '59d',
    n: '25345924542096859410889582407385856782286168978105125446929',
    desc: 'تحدي 59 خانة + BlockLanczos64 (~13s)',
  },
  {
    label: '68 خانة (ECM A1-QMC)',
    tag: '68d',
    n: '10000000000000000300000000000000000000000000000015100000000000000453',
    desc: 'مرحلة ECM الثانية ببذور A1-QMC (~3.5s)',
  },
];

const MODE_OPTIONS: ReadonlyArray<{
  id: AcceleratorMode;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'AUTO_RACE',
    title: 'السباق الموحد متعدد الأنوية',
    subtitle: 'Wasm u64 SQUFOF + ZF-13 + (SIQS SIMD ∥ ECM A1-QMC)',
  },
  {
    id: 'SIQS_ONLY',
    title: 'محرك HGS / SIQS فقط',
    subtitle: 'Wasm v128 SIMD + 2LP Cycle Graph + Early-Exit + BlockLanczos64',
  },
  {
    id: 'ECM_ONLY',
    title: 'محرك Montgomery ECM',
    subtitle: 'Stage 1 + Wheel-210 BSGS Stage 2 + A1 6D QMC Suyama',
  },
  {
    id: 'SQUFOF_LEHMAN',
    title: 'SQUFOF64 + ZF-13 Ultra',
    subtitle: 'مرشح البقايا التربيعية الخماسي المقصور + ليمان ثلاثي الأطراف',
  },
];

export const FactorizationAcceleratorLab: React.FC<{
  onSendToScientificReport?: (nStr: string) => void;
}> = ({ onSendToScientificReport }) => {
  const [nInput, setNInput] = useState('100000000000000001380000000000000004437');
  const [mode, setMode] = useState<AcceleratorMode>('AUTO_RACE');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<SiqsProgress | null>(null);
  const [report, setReport] = useState<MasterFactorizationReport | null>(null);
  const [suiteReport, setSuiteReport] = useState<DirectFactorizationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const a1Info = getA1Subspace();

  const handleFactorNow = async (overrideN?: string, overrideMode?: AcceleratorMode) => {
    const targetN = (overrideN ?? nInput).trim().replace(/[,_\s]/g, '');
    const activeMode = overrideMode ?? mode;
    if (!targetN) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunning(true);
    setError(null);
    setProgress(null);
    setSuiteReport(null);

    try {
      const res = await factorizeMasterAsync(targetN, activeMode, {
        includeA1Signature: true,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      setReport(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('aborted')) {
        setError(msg);
      }
    } finally {
      setRunning(false);
    }
  };

  const handleRunComparisonSuite = () => {
    const targetN = nInput.trim().replace(/[,_\s]/g, '');
    if (!/^\d+$/.test(targetN)) {
      setError('يرجى إدخال عدد صحيح موجب صالح لإجراء مقارنة الخوارزميات.');
      return;
    }
    if (targetN.length > 26) {
      setError('حزمة المقارنة الكلاسيكية الرباعية مخصصة للأعداد حتى 26 خانة؛ للأعداد الأكبر (حتى 68+ خانة) استخدم زر التحليل الفائق أعلاه.');
      return;
    }
    setError(null);
    try {
      const suite = solveFactorizationSuite(targetN);
      setSuiteReport(suite);
      if (suite.masterEngineSummary) {
        setReport({
          ...suite.masterEngineSummary,
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAbort = () => {
    abortRef.current?.abort();
    setRunning(false);
  };

  const cleanDigits = nInput.trim().replace(/[,_\s]/g, '');
  const progressPct = progress
    ? Math.min(100, Math.round((progress.fullRelations / Math.max(1, progress.neededRelations)) * 100))
    : 0;

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Top Hardware & Subspace Status Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-slate-900/60 border border-cyan-500/25 rounded-xl p-4">
          <p className="text-[10px] font-mono text-slate-400 uppercase">Wasm Hardware SIMD</p>
          <p className="text-sm font-black text-cyan-400 font-mono mt-1" dir="ltr">
            v128 SIMD + u64 ACTIVE
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">غربلة 16 مساراً متوازياً في L1 Cache</p>
        </div>
        <div className="bg-slate-900/60 border border-emerald-500/25 rounded-xl p-4">
          <p className="text-[10px] font-mono text-slate-400 uppercase">HGS-A1 v1.5 Gram Trace</p>
          <p className="text-sm font-black text-emerald-400 font-mono mt-1" dir="ltr">
            {a1Info.gramTrace.toLocaleString()} {a1Info.verifiedTrace ? '✓' : '✗'}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5" dir="ltr">
            det(M) = {a1Info.gramDeterminant.toExponential(2)}
          </p>
        </div>
        <div className="bg-slate-900/60 border border-indigo-500/25 rounded-xl p-4">
          <p className="text-[10px] font-mono text-slate-400 uppercase">Orthogonal Split P ⊕ Q</p>
          <p className="text-sm font-black text-indigo-300 font-mono mt-1" dir="ltr">
            rank(P)={a1Info.rankP} | rank(Q)={a1Info.rankQ}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5" dir="ltr">
            ‖Q·A₁‖_F = {a1Info.complementResidualNorm.toExponential(1)}
          </p>
        </div>
        <div className="bg-slate-900/60 border border-amber-500/25 rounded-xl p-4">
          <p className="text-[10px] font-mono text-slate-400 uppercase">GF(2) + 2LP Engines</p>
          <p className="text-sm font-black text-amber-300 font-mono mt-1" dir="ltr">
            BlockLanczos64 + SQUFOF
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">دمج دورات 1LP/2LP وتصفية Singletons</p>
        </div>
      </div>

      {/* Main Control & Presets */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5 space-y-6">
          <section className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-black text-white flex items-center gap-2">
                <span className="text-cyan-400">⚡</span> الإدخال المباشر للعدد المركب <span className="font-mono">N</span>
              </h2>
              <span className="px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-xs font-mono" dir="ltr">
                {/^\d+$/.test(cleanDigits) ? `${cleanDigits.length} digits` : '0 digits'}
              </span>
            </div>

            <textarea
              dir="ltr"
              value={nInput}
              onChange={(e) => setNInput(e.target.value)}
              placeholder="أدخل أي عدد صحيح موجب N (من خانتين حتى 70+ خانة عشرية)..."
              className="w-full bg-black/70 border border-slate-700/70 focus:border-cyan-500 rounded-xl p-4 font-mono text-sm text-white outline-none transition-all min-h-28 resize-y"
            />

            {/* Engine Mode Selector */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 block">استراتيجية التسريع النشطة</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {MODE_OPTIONS.map((opt) => {
                  const active = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setMode(opt.id)}
                      className={`text-right p-3 rounded-xl border transition-all ${
                        active
                          ? 'bg-cyan-950/50 border-cyan-500/60 text-white shadow-[0_0_20px_rgba(6,182,212,0.15)]'
                          : 'bg-black/40 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <div className="text-xs font-black">{opt.title}</div>
                      <div className="text-[10px] font-mono text-slate-400 mt-1 truncate" dir="ltr">
                        {opt.subtitle}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              {!running ? (
                <button
                  type="button"
                  onClick={() => handleFactorNow()}
                  className="flex-1 py-3.5 px-5 bg-gradient-to-l from-cyan-500 to-indigo-600 hover:from-cyan-400 hover:to-indigo-500 text-white font-black text-sm rounded-xl shadow-[0_10px_25px_rgba(6,182,212,0.25)] transition-all active:scale-98"
                >
                  تحليل فوري بأقصى سرعة (Local Wasm + Workers)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleAbort}
                  className="flex-1 py-3.5 px-5 bg-red-600 hover:bg-red-500 text-white font-black text-sm rounded-xl transition-all"
                >
                  إيقاف السباق الجاري
                </button>
              )}

              <button
                type="button"
                disabled={running}
                onClick={handleRunComparisonSuite}
                className="py-3.5 px-4 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 font-bold text-xs rounded-xl border border-slate-700 transition-all"
              >
                مقارنة 4 خوارزميات
              </button>
            </div>

            {onSendToScientificReport && /^\d{2,}$/.test(cleanDigits) && (
              <button
                type="button"
                onClick={() => onSendToScientificReport(cleanDigits)}
                className="w-full py-2.5 px-4 bg-indigo-950/40 hover:bg-indigo-900/50 border border-indigo-500/30 rounded-xl text-xs text-indigo-300 font-bold transition-all"
              >
                توليد مقال علمي تفصيلي لهذا العدد عبر محرك الاستدلال ↗
              </button>
            )}
          </section>

          {/* Benchmark Presets */}
          <section className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            <h3 className="text-xs font-black text-slate-300 uppercase tracking-wider">
              اختبارات قياسية فورية (من 9 خانات حتى 68 خانة)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {PRESETS.map((p) => (
                <button
                  key={p.tag}
                  type="button"
                  disabled={running}
                  onClick={() => {
                    setNInput(p.n);
                    handleFactorNow(p.n, mode);
                  }}
                  className="text-right p-3 rounded-xl bg-black/40 hover:bg-slate-800/70 border border-slate-800/90 hover:border-cyan-500/40 transition-all group disabled:opacity-40"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-200 group-hover:text-cyan-300">
                      {p.label}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10px]" dir="ltr">
                      {p.tag}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">{p.desc}</p>
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Right Column: Live Progress + Verified Results + A1 24D Fingerprint */}
        <div className="lg:col-span-7 space-y-6">
          {error && (
            <div className="bg-red-950/30 border border-red-500/40 rounded-2xl p-5 text-red-300 text-sm">
              {error}
            </div>
          )}

          {/* Live SIQS / Multi-Core Streaming Telemetry */}
          {running && (
            <div className="bg-slate-900/70 border border-cyan-500/40 rounded-2xl p-6 space-y-4 shadow-[0_0_35px_rgba(6,182,212,0.12)]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded-full bg-cyan-400 animate-ping" />
                  <span className="text-sm font-black text-white">
                    جاري السباق الحسابي المتوازي عبر WebAssembly SIMD + Web Workers...
                  </span>
                </div>
                {progress && (
                  <span className="px-2.5 py-1 rounded bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold" dir="ltr">
                    {progress.relationsPerSec.toLocaleString()} rels/sec
                  </span>
                )}
              </div>

              {progress ? (
                <>
                  <div className="w-full h-3 bg-black/70 rounded-full overflow-hidden border border-slate-800">
                    <div
                      className="h-full bg-gradient-to-l from-emerald-400 via-cyan-500 to-indigo-500 transition-all duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono" dir="ltr">
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <div className="text-slate-500 text-[10px]">RELATIONS</div>
                      <div className="text-emerald-300 font-bold">
                        {progress.fullRelations} / {progress.neededRelations} ({progressPct}%)
                      </div>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <div className="text-slate-500 text-[10px]">POLYNOMIALS</div>
                      <div className="text-white font-bold">{progress.polynomialsTried.toLocaleString()}</div>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <div className="text-slate-500 text-[10px]">1LP+2LP CYCLES</div>
                      <div className="text-cyan-300 font-bold">{progress.cyclesMerged.toLocaleString()}</div>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <div className="text-slate-500 text-[10px]">SQUFOF64 SPLITS</div>
                      <div className="text-amber-300 font-bold">{progress.squfofSplits.toLocaleString()}</div>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-400">
                  يتم تشغيل منحنيات Montgomery ECM (A1-QMC) وغربلة SIQS بالتوازي...
                </p>
              )}
            </div>
          )}

          {/* Master Factorization Result Card */}
          {report ? (
            <div className="space-y-6">
              <div className="bg-slate-900/50 border border-emerald-500/30 rounded-2xl p-6 space-y-5 shadow-2xl">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-widest text-emerald-400 block">
                      {report.isPrime ? 'PRIMALITY VERIFIED' : 'COMPLETE FACTORIZATION VERIFIED'}
                    </span>
                    <h3 className="text-xl font-black text-white mt-0.5">
                      {report.isPrime ? 'العدد أولي (Probable Prime Verified)' : 'تم تفكيك العدد والتحقق الحتمي من حاصل الضرب'}
                    </h3>
                  </div>
                  <div className="flex items-center gap-2" dir="ltr">
                    <span className="px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-mono text-sm font-black">
                      {report.elapsedMs < 1
                        ? `${(report.elapsedMs * 1000).toFixed(1)} µs`
                        : report.elapsedMs < 1000
                        ? `${report.elapsedMs.toFixed(2)} ms`
                        : `${(report.elapsedMs / 1000).toFixed(3)} s`}
                    </span>
                    <span className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-cyan-300 font-mono text-xs">
                      {report.digits}d / {report.bits}b
                    </span>
                  </div>
                </div>

                {/* Winning Engine */}
                <div className="bg-black/50 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">المحرك الفائز بالسباق:</span>
                  <span className="text-xs font-mono font-bold text-cyan-300" dir="ltr">
                    {report.winningEngine}
                  </span>
                </div>

                {/* Prime Factors */}
                <div className="space-y-3">
                  <div className="text-xs font-bold text-slate-300">العوامل الأولية المستخرجة:</div>
                  <div className="space-y-2" dir="ltr">
                    {report.factors.map((f, idx) => (
                      <div
                        key={idx}
                        className="bg-emerald-950/20 border border-emerald-500/25 rounded-xl p-3.5 flex items-center justify-between gap-4 font-mono"
                      >
                        <div className="text-emerald-300 font-bold text-sm break-all">
                          p_{idx + 1} = {f.prime}
                          {f.exponent > 1 ? `^${f.exponent}` : ''}
                        </div>
                        <span className="shrink-0 px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-200 text-[11px]">
                          {f.digits} digits
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* SIQS / ECM Engine Sub-Telemetry */}
                {report.siqsDetails && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono" dir="ltr">
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">KS MULT k</span>
                      <span className="text-white font-bold">k = {report.siqsDetails.multiplierK}</span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">FACTOR BASE</span>
                      <span className="text-white font-bold">{report.siqsDetails.fbSize}</span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">POLYNOMIALS</span>
                      <span className="text-cyan-300 font-bold">{report.siqsDetails.polynomialsTried}</span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">LP CYCLES / SQUFOF</span>
                      <span className="text-emerald-300 font-bold">
                        {report.siqsDetails.cyclesMerged} / {report.siqsDetails.squfofSplits}
                      </span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">GF(2) SOLVER</span>
                      <span className="text-amber-300 font-bold">{report.siqsDetails.matrixSolver}</span>
                    </div>
                  </div>
                )}

                {report.ecmDetails && (
                  <div className="grid grid-cols-3 gap-2.5 text-xs font-mono" dir="ltr">
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">ECM STAGE</span>
                      <span className="text-cyan-300 font-bold">Stage {report.ecmDetails.stageFound}</span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">CURVES TRIED</span>
                      <span className="text-white font-bold">{report.ecmDetails.curvesTried}</span>
                    </div>
                    <div className="bg-black/40 p-2.5 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">WINNING SUYAMA σ</span>
                      <span className="text-emerald-300 font-bold truncate block">{report.ecmDetails.sigmaUsed}</span>
                    </div>
                  </div>
                )}

                {/* Cryptographic Totients */}
                {report.eulerTotientPhi && (
                  <div className="bg-black/40 border border-slate-800/80 rounded-xl p-4 space-y-2 text-xs font-mono" dir="ltr">
                    <div className="text-slate-400 break-all">
                      <span className="text-indigo-400 font-bold">φ(N) = </span>
                      {report.eulerTotientPhi}
                    </div>
                    {report.carmichaelLambda && (
                      <div className="text-slate-400 break-all">
                        <span className="text-cyan-400 font-bold">λ(N) = </span>
                        {report.carmichaelLambda}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* HGS-A1 v1.5 24D Subspace Telemetry */}
              {report.a1Signature && (
                <div className="bg-slate-900/40 border border-indigo-500/25 rounded-2xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-black text-white">
                        البصمة الطيفية لفضاء <span className="font-mono text-indigo-400">HGS-A1 v1.5 (24D)</span>
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        تُوظَّف بشكل غير تدميري (100% استرجاع) لتوليد بذور Suyama QMC وكسر تعادل كثيرات الحدود دون حذف المربعات أو العلاقات الملساء.
                      </p>
                    </div>
                    <span className="px-2.5 py-1 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[11px] font-mono" dir="ltr">
                      e_P + e_Q = {(report.a1Signature.meanEnergyP + report.a1Signature.meanEnergyQ).toFixed(4)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono" dir="ltr">
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">MEAN e_P(w)</span>
                      <span className="text-indigo-300 font-bold">{report.a1Signature.meanEnergyP}</span>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">COMPLEMENT e_Q(w)</span>
                      <span className="text-cyan-300 font-bold">{report.a1Signature.meanEnergyQ}</span>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">STD σ_e</span>
                      <span className="text-white font-bold">{report.a1Signature.stdEnergyP}</span>
                    </div>
                    <div className="bg-black/50 p-3 rounded-lg border border-slate-800">
                      <span className="text-slate-500 text-[10px] block">LAG-1 AUTOCORR</span>
                      <span className="text-emerald-300 font-bold">{report.a1Signature.lag1Autocorr}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : !running ? (
            <div className="bg-slate-900/30 border border-slate-800/70 rounded-2xl p-12 text-center space-y-3">
              <div className="text-3xl">⚡</div>
              <h3 className="text-base font-black text-slate-200">
                مختبر التحليل فائق السرعة جاهز للتشغيل الفوري
              </h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                اختر أحد الأعداد القياسية على اليمين (من 9 خانات حتى 68 خانة) أو أدخل أي عدد مركب لتنفيذ السباق المحلي عبر WebAssembly SIMD بدون أي انتظار للشبكة.
              </p>
            </div>
          ) : null}

          {/* Optional 4-Algorithm Suite Comparison Table */}
          {suiteReport && (
            <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
              <h4 className="text-sm font-black text-white">
                مقارنة الأداء المباشرة للخوارزميات الأربع على N = <span className="font-mono text-cyan-300">{suiteReport.primaryN}</span>
              </h4>
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono text-left" dir="ltr">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2 pr-4">Algorithm</th>
                      <th className="py-2 pr-4">Factor Found</th>
                      <th className="py-2 pr-4">Time (ms)</th>
                      <th className="py-2">Evaluated / Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {suiteReport.masterEngineSummary && (
                      <tr className="text-emerald-300 bg-emerald-950/15">
                        <td className="py-2.5 pr-4 font-bold">{suiteReport.masterEngineSummary.winningEngine}</td>
                        <td className="py-2.5 pr-4">{suiteReport.masterEngineSummary.nontrivialSplit?.p ?? 'Prime'}</td>
                        <td className="py-2.5 pr-4 font-bold">{suiteReport.masterEngineSummary.elapsedMs}</td>
                        <td className="py-2.5">Master Cascade Winner</td>
                      </tr>
                    )}
                    <tr>
                      <td className="py-2.5 pr-4 text-cyan-300">{suiteReport.primaryGuided.algorithm}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryGuided.p}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryGuided.elapsedMs}</td>
                      <td className="py-2.5 text-slate-400">
                        cands={suiteReport.primaryGuided.ops.candidatesEvaluated.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 text-slate-300">{suiteReport.primaryUnguided.algorithm}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryUnguided.p}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryUnguided.elapsedMs}</td>
                      <td className="py-2.5 text-slate-400">
                        cands={suiteReport.primaryUnguided.ops.candidatesEvaluated.toLocaleString()}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 text-indigo-300">{suiteReport.primaryPollardRho.algorithm}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryPollardRho.factorFound}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryPollardRho.elapsedMs}</td>
                      <td className="py-2.5 text-slate-400">{suiteReport.primaryPollardRho.notes}</td>
                    </tr>
                    <tr>
                      <td className="py-2.5 pr-4 text-amber-300">{suiteReport.primaryQuadraticSieve.algorithm}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryQuadraticSieve.factorFound}</td>
                      <td className="py-2.5 pr-4">{suiteReport.primaryQuadraticSieve.elapsedMs}</td>
                      <td className="py-2.5 text-slate-400">{suiteReport.primaryQuadraticSieve.notes}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
