import React, { useEffect, useState } from 'react';
import { A1 } from './constants';
import { MatrixVisualizer } from './components/MatrixVisualizer';
import { QuantumLoader } from './components/QuantumLoader';
import { LatticeVisualizer } from './components/LatticeVisualizer';
import { FormattedArticle } from './components/FormattedArticle';
import { FactorizationAcceleratorLab } from './components/FactorizationAcceleratorLab';
import { OpenRouterModelSelector } from './components/OpenRouterModelSelector';
import { solveQuantumSystem } from './services/solverService';
import {
  checkServerOpenRouterStatus,
  fetchAllOpenRouterFreeModels,
  getStoredAutoFailover,
  getStoredOpenRouterKey,
  getStoredSelectedModel,
  inferWithOpenRouter,
  setStoredAutoFailover,
  setStoredOpenRouterKey,
  setStoredSelectedModel,
} from './services/openRouterService';
import { analyzeProblemLocally } from './utils/localProblemAnalyzer';
import { CURATED_FREE_MODELS } from './utils/openRouterShared';
import { AppState, OpenRouterFreeModel, SolverResult } from './types';
import { ResponsiveContainer, BarChart, Bar, Cell, Tooltip, XAxis, YAxis } from 'recharts';

const App: React.FC = () => {
  const [workspaceMode, setWorkspaceMode] = useState<'accelerator' | 'inference'>('accelerator');
  const [input, setInput] = useState('');
  const [state, setState] = useState<AppState>(AppState.IDLE);
  const [result, setResult] = useState<SolverResult | null>(null);
  const [activeTab, setActiveTab] = useState<'paper' | 'math'>('paper');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedCanonical, setCopiedCanonical] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);
  const [showExplanation, setShowExplanation] = useState(true);
  const [showReasoningTrace, setShowReasoningTrace] = useState(false);

  // OpenRouter Free Models & Connection State
  const [freeModels, setFreeModels] = useState<OpenRouterFreeModel[]>([...CURATED_FREE_MODELS]);
  const [isLiveCatalog, setIsLiveCatalog] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState<string>(() => getStoredSelectedModel());
  const [autoFailover, setAutoFailover] = useState<boolean>(() => getStoredAutoFailover());
  const [openRouterKey, setOpenRouterKey] = useState<string>(() => getStoredOpenRouterKey());
  const [serverKeyConfigured, setServerKeyConfigured] = useState(false);

  const loadModelsCatalog = async (forceRefresh = false) => {
    setLoadingModels(true);
    try {
      const [catalog, status] = await Promise.all([
        fetchAllOpenRouterFreeModels(forceRefresh),
        checkServerOpenRouterStatus(),
      ]);
      setFreeModels(catalog.models);
      setIsLiveCatalog(catalog.isLiveCatalog);
      setServerKeyConfigured(status.serverKeyConfigured);
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    void loadModelsCatalog(false);
  }, []);

  const handleSelectModel = (modelId: string) => {
    setSelectedModelId(modelId);
    setStoredSelectedModel(modelId);
  };

  const handleChangeApiKey = (key: string) => {
    setOpenRouterKey(key);
    setStoredOpenRouterKey(key);
  };

  const handleToggleAutoFailover = (enabled: boolean) => {
    setAutoFailover(enabled);
    setStoredAutoFailover(enabled);
  };

  const handleSolve = async () => {
    if (!input.trim()) return;
    setResult(null);
    setErrorMessage(null);
    setActiveTab('paper');
    setShowReasoningTrace(false);
    setState(AppState.ENCODING);

    try {
      // Step 1 (< 1 ms): Deterministic local structural analysis (eliminates redundant first LLM call!)
      const { vector: bVector, insights } = analyzeProblemLocally(input);

      // Step 2: Execute verified mathematical / Wasm SIMD / matrix calculations locally
      setState(AppState.CALCULATING);
      const solverOutput = await solveQuantumSystem(bVector, input, insights);

      // Step 3: Single-pass high-efficiency OpenRouter inference with strict Canonical vs Explanation split
      setState(AppState.DECODING);
      const orResponse = await inferWithOpenRouter({
        promptParams: {
          originalProblem: input,
          mode: solverOutput.mode,
          problemType: solverOutput.problemType,
          insights,
          vectorX: solverOutput.vectorX,
          spectral: solverOutput.spectral,
          subsetDetails: solverOutput.subsetDetails,
          directFactorization: solverOutput.directFactorization,
        },
        model: selectedModelId,
        autoFallback: autoFailover,
        userApiKey: openRouterKey,
        serverKeyConfigured,
      });

      setResult({
        ...solverOutput,
        solutionText: orResponse.summary,
        canonicalAnswer: orResponse.canonicalAnswer,
        explanationText: orResponse.explanation,
        reasoningTrace: orResponse.reasoningTrace,
        modelUsed: orResponse.modelUsed,
        inferenceLatencyMs: orResponse.latencyMs,
        scientificArticle: orResponse.explanation
          ? `${orResponse.canonicalAnswer}\n\n---\n\n${orResponse.explanation}`
          : orResponse.canonicalAnswer,
      });

      setState(AppState.COMPLETED);
    } catch (e: any) {
      console.error(e);
      setErrorMessage(e?.message || null);
      setState(AppState.ERROR);
    }
  };

  const handleCopyCanonical = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.canonicalAnswer || result.solutionText);
      setCopiedCanonical(true);
      setTimeout(() => setCopiedCanonical(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyReport = async () => {
    if (!result) return;
    try {
      const fullText = result.explanationText
        ? `الإجابة النموذجية:\n${result.canonicalAnswer || result.solutionText}\n\nالشرح التفصيلي:\n${result.explanationText}`
        : result.canonicalAnswer || result.scientificArticle;
      await navigator.clipboard.writeText(fullText);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const df = result?.directFactorization;
  const secondTabLabel =
    result?.mode === 'DIRECT_FACTORIZATION'
      ? 'التنفيذ والمقارنات'
      : result?.mode === 'DIRECT_MATH'
      ? 'البيانات التحليلية'
      : 'التحليل المصفوفي';

  return (
    <div className="min-h-screen bg-[#050508] text-slate-200 font-sans selection:bg-cyan-500/30 matrix-bg pb-20" dir="rtl">
      {/* Header */}
      <header className="border-b border-slate-800 bg-[#050508]/80 backdrop-blur-xl sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 min-h-20 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-cyan-500 to-indigo-600 flex items-center justify-center shadow-[0_0_20px_rgba(6,182,212,0.4)]">
              <span className="font-black text-white text-xl">M</span>
            </div>
            <div>
              <h1 className="text-2xl font-black tracking-tight bg-clip-text text-transparent bg-gradient-to-l from-white to-slate-400">
                محرك التحليل والنمذجة المصفوفية الفائق
              </h1>
              <p className="text-[10px] font-mono text-cyan-500/80 uppercase tracking-widest">
                Wasm v128 SIMD · SIQS/HGS · OpenRouter Free Models
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Top-Level Workspace Switch */}
            <div className="flex bg-slate-900/90 p-1 rounded-xl border border-slate-800">
              <button
                type="button"
                onClick={() => setWorkspaceMode('accelerator')}
                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  workspaceMode === 'accelerator'
                    ? 'bg-cyan-600 text-white shadow-lg'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                ⚡ مختبر التسريع الفائق
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceMode('inference')}
                className={`px-3.5 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  workspaceMode === 'inference'
                    ? 'bg-indigo-600 text-white shadow-lg'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                🧠 الاستدلال والنمذجة العلمية
              </button>
            </div>

            {workspaceMode === 'inference' && state === AppState.COMPLETED && (
              <div className="flex bg-slate-900 p-1 rounded-lg border border-slate-800">
                <button
                  onClick={() => setActiveTab('paper')}
                  className={`px-4 py-1.5 text-xs rounded-md transition-all ${
                    activeTab === 'paper' ? 'bg-indigo-600 text-white shadow-lg' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  الإجابة النموذجية والشرح
                </button>
                <button
                  onClick={() => setActiveTab('math')}
                  className={`px-4 py-1.5 text-xs rounded-md transition-all ${
                    activeTab === 'math' ? 'bg-indigo-600 text-white shadow-lg' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {secondTabLabel}
                </button>
              </div>
            )}
            <div className="w-3 h-3 rounded-full bg-green-500 shadow-[0_0_10px_rgba(34,197,94,0.5)] animate-pulse" />
          </div>
        </div>
      </header>

      {workspaceMode === 'accelerator' ? (
        <main className="max-w-7xl mx-auto px-6 py-10">
          <FactorizationAcceleratorLab
            onSendToScientificReport={(nStr) => {
              setInput(`قم بتحليل العدد الصحيح المركب N = ${nStr} وإيجاد عوامله الأولية ومقارنة خوارزميات التحليل رياضياً.`);
              setWorkspaceMode('inference');
            }}
          />
        </main>
      ) : (
      <main className="max-w-7xl mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-12 gap-10">
        {/* Input Control Panel */}
        <div className="lg:col-span-4 space-y-6">
          {/* OpenRouter Free Model Selector & API Key Bar */}
          <OpenRouterModelSelector
            models={freeModels}
            isLiveCatalog={isLiveCatalog}
            loadingModels={loadingModels}
            selectedModelId={selectedModelId}
            onSelectModel={handleSelectModel}
            onRefreshModels={() => void loadModelsCatalog(true)}
            autoFailover={autoFailover}
            onToggleAutoFailover={handleToggleAutoFailover}
            apiKey={openRouterKey}
            onChangeApiKey={handleChangeApiKey}
            serverKeyConfigured={serverKeyConfigured}
          />

          <section className="bg-slate-900/40 border border-slate-800 p-7 rounded-2xl backdrop-blur-md shadow-2xl relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-32 h-32 bg-cyan-500/5 blur-[80px] pointer-events-none" />
            <h2 className="text-xl font-black mb-4 flex items-center gap-3 text-white">
              <span className="text-cyan-500">01.</span> السؤال أو المسألة العلمية
            </h2>
            <textarea
              className="w-full bg-black/60 border border-slate-700/50 rounded-xl p-5 text-sm leading-relaxed text-slate-100 focus:border-cyan-500/50 outline-none transition-all resize-y min-h-44 shadow-inner"
              placeholder="اكتب سؤالك الرياضي أو العلمي بدقة... ستحصل على إجابة نموذجية متقيدة حرفياً بالسؤال، متبوعة بقسم مستقل للشرح التفصيلي."
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button
              onClick={handleSolve}
              disabled={state !== AppState.IDLE && state !== AppState.COMPLETED && state !== AppState.ERROR}
              className="w-full mt-5 py-4 bg-gradient-to-l from-cyan-500 to-indigo-600 hover:from-cyan-400 hover:to-indigo-500 text-white disabled:opacity-50 rounded-xl font-black text-sm uppercase tracking-wider transition-all transform active:scale-95 shadow-[0_10px_30px_rgba(6,182,212,0.2)]"
            >
              {state === AppState.IDLE || state === AppState.COMPLETED || state === AppState.ERROR
                ? 'بدء الاستدلال النموذجي عبر OpenRouter'
                : 'جاري الحساب والاستدلال...'}
            </button>
          </section>

          {result && (
            <section className="space-y-6 animate-fade-in-up">
              <div className="bg-indigo-950/20 border border-indigo-500/20 p-6 rounded-2xl">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-indigo-400 font-bold text-xs uppercase tracking-widest">
                    Problem Classification
                  </h3>
                  <span
                    dir="ltr"
                    className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-mono text-indigo-300"
                  >
                    {result.problemType}
                  </span>
                </div>
                <div className="space-y-3">
                  {result.modelingInsights.concepts.slice(0, 4).map((c, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs text-slate-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                      <span>{c}</span>
                    </div>
                  ))}
                </div>
              </div>

              {result.mode === 'DIRECT_FACTORIZATION' && df ? (
                <div className="bg-emerald-950/20 border border-emerald-500/25 p-6 rounded-2xl space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-emerald-400 font-bold text-xs uppercase tracking-widest">
                      Verified BigInt Collision
                    </h3>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-mono">
                      VERIFIED
                    </span>
                  </div>
                  <div className="space-y-2 text-xs font-mono" dir="ltr">
                    <div className="flex justify-between text-slate-300 gap-2">
                      <span className="text-slate-500 shrink-0">N =</span>
                      <span className="text-white font-bold break-all text-right">{df.primaryN}</span>
                    </div>
                    <div className="flex justify-between text-slate-300 gap-2">
                      <span className="text-slate-500 shrink-0">p × q =</span>
                      <span className="text-emerald-300 font-bold break-all text-right">
                        {df.primaryGuided.p} × {df.primaryGuided.q}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-300 gap-2">
                      <span className="text-slate-500 shrink-0">gcd(a-b, N) =</span>
                      <span className="text-white break-all text-right">{df.primaryGuided.gcdValue}</span>
                    </div>
                  </div>
                </div>
              ) : result.mode === 'MATRIX' && result.lll.reducedBasis.length > 0 ? (
                <LatticeVisualizer
                  basis={result.lll.reducedBasis.map((row) => row.slice(0, 6))}
                  shortestVector={result.lll.shortestVector}
                />
              ) : null}
            </section>
          )}
        </div>

        {/* Dynamic Content Panel */}
        <div className="lg:col-span-8 space-y-8">
          <div className="min-h-[700px] bg-slate-900/20 border border-slate-800/50 rounded-3xl p-6 sm:p-10 flex flex-col relative overflow-hidden">
            {state === AppState.IDLE && (
              <div className="flex-1 flex flex-col items-center justify-center text-slate-700 text-center max-w-lg mx-auto">
                <div className="text-7xl mb-6 font-black opacity-10 select-none font-mono" dir="ltr">
                  OPENROUTER
                </div>
                <h3 className="text-xl font-bold text-slate-300 mb-3">
                  نظام الاستدلال النموذجي المتقيد بالسؤال
                </h3>
                <p className="text-sm leading-relaxed text-slate-400">
                  اختر أي نموذج مجاني من نماذج <span className="text-cyan-400 font-mono">OpenRouter.ai</span>، ثم اطرح مسألتك لتحصل على <strong>إجابة نموذجية محكمة متقيدة حرفياً بالسؤال</strong>، مع <strong>قسم مستقل مخصص للشرح التفصيلي والبرهان</strong>.
                </p>
              </div>
            )}

            {state !== AppState.IDLE && state !== AppState.COMPLETED && state !== AppState.ERROR && (
              <div className="flex-1 flex flex-col items-center justify-center">
                <QuantumLoader
                  text={
                    state === AppState.ENCODING
                      ? 'تحليل بنية السؤال واستخلاص القيود الرياضية محلياً...'
                      : state === AppState.CALCULATING
                      ? 'تنفيذ الحسابات الحتمية الدقيقة عبر محرك Wasm SIMD...'
                      : `صياغة الإجابة النموذجية والشرح عبر ${selectedModelId}...`
                  }
                />
              </div>
            )}

            {state === AppState.COMPLETED && result && (
              <div className="flex-1 flex flex-col gap-6 z-10 animate-fade-in">
                {activeTab === 'paper' ? (
                  <>
                    {/* Top Metadata & Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/60 border border-slate-800 rounded-2xl px-5 py-3.5">
                      <div className="flex flex-wrap items-center gap-2.5" dir="ltr">
                        <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 font-bold">
                          {result.modelUsed || selectedModelId}
                        </span>
                        {typeof result.inferenceLatencyMs === 'number' && (
                          <span className="px-2 py-1 rounded-md bg-slate-800 text-[11px] font-mono text-cyan-300">
                            {(result.inferenceLatencyMs / 1000).toFixed(2)}s
                          </span>
                        )}
                        <span className="px-2 py-1 rounded-md bg-indigo-500/10 border border-indigo-500/25 text-[10px] font-mono text-indigo-300">
                          {result.problemType}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleCopyCanonical}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-xs text-emerald-200 font-bold transition-colors"
                        >
                          {copiedCanonical ? '✓ تم نسخ الإجابة النموذجية' : 'نسخ الإجابة النموذجية'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyReport}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 transition-colors"
                        >
                          {copiedReport ? '✓ تم نسخ الكل' : 'نسخ مع الشرح'}
                        </button>
                      </div>
                    </div>

                    {/* SECTION 1: Strict Canonical Answer Card (الإجابة النموذجية المتقيدة بالسؤال) */}
                    <section className="bg-gradient-to-b from-emerald-950/20 to-slate-950/60 p-6 sm:p-8 rounded-3xl border border-emerald-500/35 shadow-[0_0_40px_rgba(16,185,129,0.07)] space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 pb-4">
                        <div className="flex items-center gap-2.5">
                          <span className="w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-300 text-sm font-black">
                            ✓
                          </span>
                          <div>
                            <h2 className="text-base sm:text-lg font-black text-white">
                              الإجابة النموذجية المعتمدة
                            </h2>
                            <p className="text-[11px] text-emerald-400/80">
                              إجابة مباشرة ومحكمة متقيدة بحدود السؤال ومطالبه دون حشو أو استطراد
                            </p>
                          </div>
                        </div>
                        <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-mono uppercase tracking-wider" dir="ltr">
                          STRICT CANONICAL ANSWER
                        </span>
                      </div>

                      {/* Concise Headline Summary */}
                      {result.solutionText && (
                        <div className="bg-black/40 border-r-4 border-emerald-400 rounded-xl px-4 py-3 text-sm sm:text-base font-bold text-emerald-100 leading-relaxed">
                          {result.solutionText}
                        </div>
                      )}

                      {/* Canonical Body */}
                      <div className="max-w-none">
                        <FormattedArticle content={result.canonicalAnswer || result.scientificArticle} />
                      </div>
                    </section>

                    {/* SECTION 2: Dedicated Explanation Card (قسم الشرح التفصيلي والمنهجي) */}
                    {result.explanationText && result.explanationText.trim().length > 0 && (
                      <section className="bg-slate-900/40 border border-cyan-500/25 rounded-3xl overflow-hidden shadow-xl">
                        <button
                          type="button"
                          onClick={() => setShowExplanation((v) => !v)}
                          className="w-full px-6 sm:px-8 py-5 flex items-center justify-between gap-4 bg-cyan-950/20 hover:bg-cyan-950/30 border-b border-cyan-500/15 transition-colors text-right"
                        >
                          <div className="flex items-center gap-3">
                            <span className="w-7 h-7 rounded-lg bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-300 text-sm">
                              📘
                            </span>
                            <div>
                              <h3 className="text-base font-black text-white">
                                قسم الشرح التفصيلي والبرهان المنهجي
                              </h3>
                              <p className="text-[11px] text-slate-400">
                                قسم مستقل مخصص لتوضيح خطوات الحل، البراهين، التحقق الرياضي، والأمثلة الداعمة
                              </p>
                            </div>
                          </div>
                          <span className="shrink-0 px-3 py-1 rounded-lg bg-slate-800 text-cyan-300 text-xs font-bold">
                            {showExplanation ? 'طي الشرح ▲' : 'إظهار الشرح ▼'}
                          </span>
                        </button>

                        {showExplanation && (
                          <div className="p-6 sm:p-8 max-w-none animate-fade-in">
                            <FormattedArticle content={result.explanationText} />
                          </div>
                        )}
                      </section>
                    )}

                    {/* Optional SECTION 3: Reasoning Model Internal Trace (<think>) */}
                    {result.reasoningTrace && (
                      <section className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowReasoningTrace((v) => !v)}
                          className="w-full px-5 py-3.5 flex items-center justify-between text-right hover:bg-slate-900/60 transition-colors"
                        >
                          <span className="text-xs font-bold text-slate-400">
                            🧩 مسودة التفكير الداخلي للنموذج (<span className="font-mono">Reasoning Trace</span>)
                          </span>
                          <span className="text-[11px] text-indigo-400 font-bold">
                            {showReasoningTrace ? 'إخفاء ▲' : 'عرض مسار التفكير ▼'}
                          </span>
                        </button>
                        {showReasoningTrace && (
                          <pre className="px-5 py-4 border-t border-slate-800 text-xs text-slate-400 whitespace-pre-wrap leading-relaxed font-sans max-h-96 overflow-y-auto">
                            {result.reasoningTrace}
                          </pre>
                        )}
                      </section>
                    )}
                  </>
                ) : result.mode === 'DIRECT_FACTORIZATION' && df ? (
                  /* Direct Factorization Execution & Benchmarks Tab */
                  <div className="space-y-8 animate-fade-in">
                    {/* Verification Banner */}
                    <div className="bg-emerald-950/20 border border-emerald-500/25 p-6 rounded-2xl">
                      <div className="flex flex-wrap justify-between items-center gap-3 mb-5">
                        <h3 className="text-emerald-400 font-bold text-xs uppercase tracking-widest">
                          Verified Quadratic Collision Execution (BigInt)
                        </h3>
                        <div className="flex gap-2 text-[10px] font-mono" dir="ltr">
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                            a² ≡ b² (mod N): {String(df.primaryGuided.verifiedSquareCongruence)}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                            1 &lt; gcd(a-b,N) &lt; N: {String(df.primaryGuided.verifiedNontrivialGcd)}
                          </span>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center" dir="ltr">
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-[10px] text-slate-500 uppercase">Target N</div>
                          <div className="text-lg font-mono font-bold text-white mt-1">{df.primaryN}</div>
                        </div>
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-[10px] text-slate-500 uppercase">Factors (p × q)</div>
                          <div className="text-lg font-mono font-bold text-emerald-400 mt-1">
                            {df.primaryGuided.p} × {df.primaryGuided.q}
                          </div>
                        </div>
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-[10px] text-slate-500 uppercase">Collision (a, b)</div>
                          <div className="text-lg font-mono font-bold text-cyan-400 mt-1">
                            ({df.primaryGuided.a}, {df.primaryGuided.b})
                          </div>
                        </div>
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-[10px] text-slate-500 uppercase">Auxiliary Moduli</div>
                          <div className="text-xs font-mono font-bold text-indigo-300 mt-2">
                            [{df.auxiliaryModuli.join(', ')}]
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Operation Counts Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4" dir="ltr">
                      <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800 text-center">
                        <div className="text-2xl font-black text-cyan-400 font-mono">
                          {df.primaryGuided.ops.additions}
                        </div>
                        <div className="text-[10px] text-slate-400 uppercase mt-1">Additions</div>
                      </div>
                      <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800 text-center">
                        <div className="text-2xl font-black text-indigo-400 font-mono">
                          {df.primaryGuided.ops.multiplications}
                        </div>
                        <div className="text-[10px] text-slate-400 uppercase mt-1">Multiplications</div>
                      </div>
                      <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800 text-center">
                        <div className="text-2xl font-black text-purple-400 font-mono">
                          {df.primaryGuided.ops.squarings}
                        </div>
                        <div className="text-[10px] text-slate-400 uppercase mt-1">Squarings</div>
                      </div>
                      <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800 text-center">
                        <div className="text-2xl font-black text-emerald-400 font-mono">
                          {df.primaryGuided.ops.gcds}
                        </div>
                        <div className="text-[10px] text-slate-400 uppercase mt-1">GCD Calls</div>
                      </div>
                    </div>

                    {/* Algorithm Comparison Chart for Primary N */}
                    <div className="bg-slate-900/60 p-6 rounded-2xl border border-slate-800">
                      <div className="flex justify-between items-center mb-4">
                        <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">
                          Total Core Operations Comparison (N = {df.primaryN})
                        </h4>
                        <span className="text-[10px] font-mono text-cyan-400" dir="ltr">
                          add + mul + sqr + gcd
                        </span>
                      </div>
                      <div className="h-56" dir="ltr">
                        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                          <BarChart
                            data={[
                              {
                                name: 'Modular-Guided',
                                totalOps:
                                  df.primaryGuided.ops.additions +
                                  df.primaryGuided.ops.multiplications +
                                  df.primaryGuided.ops.squarings +
                                  df.primaryGuided.ops.gcds,
                              },
                              {
                                name: 'Unguided',
                                totalOps:
                                  df.primaryUnguided.ops.additions +
                                  df.primaryUnguided.ops.multiplications +
                                  df.primaryUnguided.ops.squarings +
                                  df.primaryUnguided.ops.gcds,
                              },
                              {
                                name: 'Pollard Rho',
                                totalOps:
                                  df.primaryPollardRho.ops.additions +
                                  df.primaryPollardRho.ops.multiplications +
                                  df.primaryPollardRho.ops.squarings +
                                  df.primaryPollardRho.ops.gcds,
                              },
                              {
                                name: 'Quadratic Sieve',
                                totalOps:
                                  df.primaryQuadraticSieve.ops.additions +
                                  df.primaryQuadraticSieve.ops.multiplications +
                                  df.primaryQuadraticSieve.ops.squarings +
                                  df.primaryQuadraticSieve.ops.gcds,
                              },
                            ]}
                          >
                            <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                            <YAxis stroke="#94a3b8" fontSize={11} />
                            <Tooltip
                              cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                              contentStyle={{ backgroundColor: '#090d16', border: '1px solid #334155', borderRadius: '8px' }}
                            />
                            <Bar dataKey="totalOps" radius={[6, 6, 0, 0]}>
                              <Cell fill="#06b6d4" />
                              <Cell fill="#64748b" />
                              <Cell fill="#8b5cf6" />
                              <Cell fill="#10b981" />
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    {/* Balanced vs Unbalanced Benchmark Table */}
                    <div className="bg-slate-900/60 p-6 rounded-2xl border border-slate-800 space-y-4">
                      <h4 className="text-xs font-bold text-slate-400 uppercase tracking-widest">
                        Balanced & Unbalanced Semiprime Benchmarks
                      </h4>
                      <div className="overflow-x-auto" dir="ltr">
                        <table className="w-full text-xs text-left border-collapse font-mono">
                          <thead>
                            <tr className="border-b border-slate-800 text-cyan-400">
                              <th className="py-3 px-3">Case</th>
                              <th className="py-3 px-3">N (p × q)</th>
                              <th className="py-3 px-3">Guided (eval / pass / sqr)</th>
                              <th className="py-3 px-3">Unguided (sqr / isqrt)</th>
                              <th className="py-3 px-3">Pollard Rho (steps)</th>
                              <th className="py-3 px-3">QS (steps)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70 text-slate-300">
                            {df.benchmarks.map((row, idx) => (
                              <tr key={idx} className="hover:bg-white/[0.02]">
                                <td className="py-3 px-3 text-slate-200">{row.label}</td>
                                <td className="py-3 px-3">
                                  <div>{row.n}</div>
                                  <div className="text-[10px] text-emerald-400">
                                    {row.p} × {row.q}
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-cyan-300">
                                  {row.guided.ops.candidatesEvaluated} / {row.guided.ops.modFilterPassed} /{' '}
                                  {row.guided.ops.squarings}
                                </td>
                                <td className="py-3 px-3 text-slate-400">
                                  {row.unguided.ops.squarings} / {row.unguided.ops.isqrtCalls}
                                </td>
                                <td className="py-3 px-3 text-indigo-300">{row.pollardRho.steps}</td>
                                <td className="py-3 px-3 text-emerald-300">{row.quadraticSieve.steps}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                ) : result.mode === 'DIRECT_MATH' ? (
                  /* Direct Math Structure View */
                  <div className="space-y-6 animate-fade-in">
                    <div className="bg-slate-900/60 p-6 rounded-2xl border border-slate-800 space-y-4">
                      <h3 className="text-cyan-400 font-bold text-xs uppercase tracking-widest">
                        Extracted Mathematical Parameters
                      </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-xs text-slate-500 mb-2">المتغيرات</div>
                          <div className="flex flex-wrap gap-2">
                            {result.modelingInsights.variables.map((v, i) => (
                              <span
                                key={i}
                                dir="ltr"
                                className="px-2.5 py-1 rounded bg-indigo-500/10 border border-indigo-500/20 text-xs font-mono text-indigo-300"
                              >
                                {v}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="bg-black/40 p-4 rounded-xl border border-slate-800">
                          <div className="text-xs text-slate-500 mb-2">الهدف الرياضي</div>
                          <p className="text-slate-200 text-xs leading-relaxed">
                            {result.modelingInsights.objectiveFunction}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Original Mathematical Analysis View (MATRIX mode) */
                  <div className="space-y-8 animate-fade-in">
                    {result.subsetDetails && (
                      <div className="bg-emerald-950/20 border border-emerald-500/20 p-6 rounded-2xl animate-fade-in">
                        <h3 className="text-emerald-400 font-bold text-xs uppercase tracking-widest mb-4 flex justify-between items-center">
                          Subset Sum Identification (Heuristic)
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              result.subsetDetails.status === 'SAT'
                                ? 'bg-emerald-500/20 text-emerald-400'
                                : 'bg-amber-500/20 text-amber-400'
                            }`}
                          >
                            {result.subsetDetails.status}
                          </span>
                        </h3>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                          <div>
                            <span className="text-[10px] text-slate-500 block uppercase tracking-tighter">Target Norm</span>
                            <span className="text-xl font-mono text-white">{result.subsetDetails.target}</span>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500 block uppercase tracking-tighter mb-1">Found Elements</span>
                            <div className="flex flex-wrap gap-2">
                              {result.subsetDetails.foundSubset.map((s, i) => (
                                <span
                                  key={i}
                                  className="px-2 py-1 bg-emerald-500/10 border border-emerald-500/20 text-[10px] rounded text-emerald-300"
                                >
                                  {s}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-500 block uppercase tracking-tighter">Residual Energy</span>
                            <span className="text-xl font-mono text-emerald-400">{result.subsetDetails.residual}</span>
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <MatrixVisualizer data={A1} title="Constraint Matrix [A1] - Intensity Heatmap" />
                      <MatrixVisualizer data={[result.vectorX]} title="Solution Vector [X]" color="bg-indigo-500" />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="bg-slate-900/60 p-6 rounded-2xl border border-slate-800">
                        <div className="flex justify-between items-center mb-4">
                          <h4 className="text-xs font-bold text-slate-500 uppercase tracking-widest">Spectral Density</h4>
                          <div className="flex items-center gap-3 text-[10px] font-mono">
                            <span className="text-slate-500">Cond: {result.spectral.conditionNumber.toFixed(2)}</span>
                            <span className="text-cyan-500 font-bold">
                              LLL Cond: {result.spectral.lllConditionNumber.toFixed(2)}
                            </span>
                          </div>
                        </div>
                        <div className="h-48">
                          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                            <BarChart data={result.spectral.singularValues.map((v, i) => ({ n: i + 1, v }))}>
                              <Bar dataKey="v" radius={[4, 4, 0, 0]}>
                                {result.spectral.singularValues.map((v, i) => (
                                  <Cell key={i} fill={v > 200 ? '#8b5cf6' : '#475569'} />
                                ))}
                              </Bar>
                              <Tooltip cursor={{ fill: 'transparent' }} contentStyle={{ backgroundColor: '#000', border: 'none' }} />
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>

                      <div className="bg-slate-900/60 p-6 rounded-2xl border border-slate-800 flex flex-col justify-center items-center text-center">
                        <div className="text-4xl font-black text-cyan-500 mb-2">{result.integralityGap.toFixed(4)}</div>
                        <div className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">Integrality Gap</div>
                        <p className="text-[10px] text-slate-600 mt-4 max-w-[200px]">
                          مدى دقة التقريب من الحل المستمر إلى الفضاء المتقطع [0,1].
                        </p>
                      </div>
                    </div>

                    <div className="bg-slate-900/60 p-8 rounded-2xl border border-slate-800">
                      <h4 className="text-xs font-bold text-slate-500 uppercase mb-6 tracking-widest">
                        Stiffness vs Sloppiness Analysis
                      </h4>
                      <div className="flex gap-10">
                        <div className="flex-1">
                          <div className="text-2xl font-bold text-indigo-400">{result.spectral.stiffDirections}</div>
                          <div className="text-[10px] text-slate-500">Stiff Directions (Sensitive)</div>
                          <div className="w-full h-1 bg-slate-800 mt-2 overflow-hidden rounded-full">
                            <div
                              className="h-full bg-indigo-500"
                              style={{
                                width: `${
                                  (result.spectral.stiffDirections / (result.spectral.singularValues.length || 1)) * 100
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                        <div className="flex-1">
                          <div className="text-2xl font-bold text-emerald-400">{result.spectral.sloppyDirections}</div>
                          <div className="text-[10px] text-slate-500">Sloppy Directions (Flexible)</div>
                          <div className="w-full h-1 bg-slate-800 mt-2 overflow-hidden rounded-full">
                            <div
                              className="h-full bg-emerald-500"
                              style={{
                                width: `${
                                  (result.spectral.sloppyDirections / (result.spectral.singularValues.length || 1)) * 100
                                }%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {state === AppState.ERROR && (
              <div className="flex-1 flex flex-col items-center justify-center text-red-400">
                <div className="text-5xl mb-4">⚠️</div>
                <p className="font-bold">تعذر إتمام عملية الاستدلال.</p>
                <p className="text-xs opacity-80 mt-2 text-center max-w-md leading-relaxed">
                  {errorMessage || 'يرجى التحقق من مفتاح OpenRouter API أو اختيار نموذج مجاني آخر.'}
                </p>
                <button
                  onClick={() => setState(AppState.IDLE)}
                  className="mt-8 px-6 py-2 bg-red-500/10 border border-red-500/30 rounded-lg text-xs hover:bg-red-500/20 transition-all"
                >
                  المحاولة مجدداً
                </button>
              </div>
            )}
          </div>
        </div>
      </main>
      )}
    </div>
  );
};

export default App;
